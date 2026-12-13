import { validDailyBudget } from '../security/brandAccess.js';
import { summarizeEffectiveAiConfig } from '../services/aiAssistant.js';
import {
  POST_INVENTORY_NETWORKS,
  readPostWindow,
  recentPostWindow,
  describePostInventoryCoverage,
  postInventoryNotice,
  premergePostInventory,
  recordPublishedDeliveries,
  selectPostsPublishedInWindow
} from '../services/postInventory.js';
import { presentPostRows } from '../services/postMetrics.js';
import {
  assertTrustedBrowserOrigin,
  destroyUserSession,
  enforceRateLimit,
  escapeHtml,
  getClientAddress,
  getClientIp,
  getCookieValue,
  getRequestOrigin,
  isHttpsRequest,
  issueUserSession,
  presentSafeUserProfile,
  readStringField,
  requireAuthContext,
  requireUser,
  resolveAuthenticatedUser,
  sanitizeDisplayName,
  sanitizeExternalUrl,
  sanitizeTrackingIdentifier,
  verifyTurnstileToken,
  getTurnstileConfig
} from '../security/authGuard.js';
import {
  computeActionPayloadHash,
  hasMcpScope,
  MCP_SCOPE_CATALOG,
  validateMcpScopesInput
} from '../services/mcpScopes.js';
import {
  buildAuthorizationServerMetadata,
  buildOAuthRedirectUrl,
  buildProtectedResourceMetadata,
  exchangeAuthorizationCodeForTokens,
  extractClientCredentials,
  issueAuthorizationCode,
  parseOAuthRequestBody,
  presentOAuthGrant,
  registerDynamicOAuthClient,
  revokeOAuthToken,
  rotateRefreshToken,
  validateAuthorizeRequestParams
} from '../services/mcpOAuth.js';
import {
  handleMcpJsonRpc,
  MCP_PROMPTS,
  MCP_SERVER_INFO,
  MCP_TOOL_DEFINITIONS,
  SUPPORTED_MCP_PROTOCOL_VERSIONS
} from '../services/mcpServer.js';
import { buildOpenApiSpec } from '../services/openApiSpec.js';
import {
  buildTotpUri,
  generateTotpSecret,
  hashPassword,
  isStoredTokenHash,
  needsPasswordRehash,
  randomToken,
  REVOKED_API_TOKEN_PREFIX,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStr,
  UNISSUED_API_TOKEN_PREFIX,
  validatePasswordPolicy,
  verifyDummyPassword,
  verifyPassword,
  verifyTotpCode,
  verifyTotpCodeWithStep
} from '../security/crypto.js';
import {
  findWorkspaceOwnerForItem,
  listAccessibleBlogIds,
  listAccessibleBrands,
  resolveBrandAccess
} from '../security/brandAccess.js';
import { resolveEffectiveFeatures } from '../services/featureFlags.js';
import { renderBrandedEmailHtml, sendTransactionalEmail } from '../services/mailer.js';
import type { BinaryHttpPayload } from '../services/media.js';
import { verifyAndConnectRealChannel } from '../services/oauthFlow.js';
import {
  buildSocialAuthorizeUrl,
  exchangeSocialAuthCode,
  getAvailableSocialAuthProviders,
  parseSocialAuthProvider,
  resolveSocialAuthCredentials,
  sanitizePostAuthRedirectPath,
  type VerifiedSocialProfile
} from '../services/socialAuth.js';
import {
  dispatchOutboundSocialReply,
  mergeDeliveryResults,
  NETWORK_PUBLISH_CAPABILITIES,
  PreDispatchReplyError,
  PublishClaimLostError,
  publishPostToConnectedNetworks,
  expandAccountHistoryReceipts,
  resolveLegacyCoverPublishHold,
  type LegacyCoverPublishHold
} from '../services/socialPublish.js';
import {
  getPendingNoWriteApprovalRelease,
  noWriteRecoveryMessage,
  recordPendingNoWriteApprovalRelease,
  retireFinishedAdOperationMarkers,
  stampAdCampaignFieldGenerations,
  trackAdOperation
} from '../services/sync/remoteAdCampaigns.js';
import {
  getProviderManageUrl,
  isImportedAdCampaign,
  mergeSyncedBrandState,
  reconcileRemoteAdCampaignState,
  syncBrandChannelMetrics,
  updateRemoteAdCampaign,
  verifyLiveWebsiteTracker
} from '../services/socialSync.js';
import { getMetaCurrencyOffset, recordInitialMetricSnapshot } from '../services/socialTransport.js';
import { instagramCoverageNotice } from '../services/metricSnapshots.js';
import { endMetricAccount } from '../services/metricAccounts.js';
import {
  type CanonicalBrandMetrics,
  type EngagementSet,
  isPaidNetwork,
  computeCanonicalBrandMetrics,
  comparePeriodsLikeForLike,
  presentDailySeries,
  measuredTotal,
  summarizeDayCoverage
} from '../services/analyticsMetrics.js';
import { resolveReportingInterval } from '../services/reportingInterval.js';
import { buildEvolutionDeepDive } from '../services/contentInsights.js';
import { buildBrandCommandCenter, validateMonthlyGoalsInput } from '../services/commandCenter.js';
import {
  applyPillarOverride,
  buildBrandContentIntelligence,
  resolveBrandPillars,
  validateContentPillarsInput,
  validatePillarOverrideInput
} from '../services/contentIntelligence.js';
import {
  dispatchExternalAlerts,
  evaluateBrandAlerts,
  recordAlertsInWorkspace,
  resolveBrandAlertConfig,
  validateBrandAlertConfigInputAsync,
  type GeneratedAlert
} from '../services/proactiveAlerts.js';
import { describeTemplate, resolveReportSections } from '../services/reportSections.js';
import { indexTaggedPublications, normalizeTag, presentHashtagTracker } from '../services/tagTrackers.js';
import { localDateOf } from '../services/reportingDay.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { checkMonthlyPostQuota } from '../services/plannerQuota.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision,
  computePlannerPostRevision,
  hasOutboundCoverFields,
  postToRevisionInput,
  resolvePostDestinationAccountIds,
  sanitizeNetworkOverrides
} from '../services/plannerRevision.js';
import {
  autoListEntrySnapshot,
  TOKEN_SCHEDULE_HOLD_ERROR,
  TOKEN_SCHEDULE_HOLD_NOTE
} from '../services/publishApproval.js';
import { buildMetricsCsv, buildReportPdfBytes, snapshotReportDailyRows } from '../services/reportExport.js';
import {
  resolveZonedLocalDateTime,
  zonedLocalToUtcIso,
  type DstGapPolicy
} from '../services/timezone.js';
import {
  buildEmbedTrackerScript,
  recordBrandWebEvent,
  resolveCountryName,
  resolvePublicPageTracking,
  sanitizeTelemetryPath,
  sanitizeTelemetryReferrer
} from '../services/trackerScript.js';
import { campaignUnitRatios, ratioOrNull } from '../services/adRatios.js';
import { isAutomatedClient, webEventRowId } from '../services/webEventProducers.js';
import { noteCollectDrop, summarizeCollectDrops } from '../services/collectDrops.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import {
  applyAdminEntitlements,
  createBrandRecord,
  createCleanUserWorkspace,
  ensureBrandConnectionMap,
  isNetworkKey,
  NEW_USER_TRIAL_PLAN,
  PLAN_QUOTAS,
  UNLIMITED_BRAND_LIMIT,
  SYSTEM_REPORT_TEMPLATES
} from '../workspaceTemplate.js';
import {
  SavePreconditionError,
  type AdCampaign,
  type AutoList,
  type AutoListEntry,
  type BeeloftDatabase,
  type HashtagTrack,
  type InboxThread,
  type NetworkKey,
  type PlannerPost,
  type PlatformRepository,
  type PostDeliveryResult,
  type ReportArchiveItem,
  type RouteRegistry,
  type SmartLink,
  type UserAccountRow,
  type UserProfile
} from '../types.js';

/**
 * Revision records (`<postId>-rev-*`) of one brand grouped by the post they belong to. A record
 * is listed under every prefix that ends before a `-rev-` marker, which is exactly the set of
 * post IDs whose `startsWith(`${post.id}-rev-`)` test it would pass.
 */
function indexRevisionRecordsByParent(collections: PlannerPost[][], blogId: number): Map<string, PlannerPost[]> {
  const byParent = new Map<string, PlannerPost[]>();
  for (const collection of collections) {
    for (const rec of collection) {
      if (rec.blogId !== blogId) continue;
      for (let at = rec.id.indexOf('-rev-'); at >= 0; at = rec.id.indexOf('-rev-', at + 1)) {
        const parentId = rec.id.slice(0, at);
        const list = byParent.get(parentId);
        if (list) list.push(rec);
        else byParent.set(parentId, [rec]);
      }
    }
  }
  return byParent;
}

/**
 * A PUBLISHED receipt as stored on the revision record that archives an edited post. A receipt
 * with no content digest on a custom-cover post predates cover-image tracking: it never
 * established which cover was sent, so it must stay unstamped. Stamping it with the cover-aware
 * digest would later read as proof that the current cover was delivered. Without cover fields
 * the cover-aware and cover-less digests are the same value, so the stamp is exact.
 */
function archiveReceiptForRevision(
  receipt: PostDeliveryResult,
  archivedMedia: PlannerPost['media'],
  archivedContentRevision: string
): PostDeliveryResult {
  if (receipt.contentRevision || hasOutboundCoverFields(archivedMedia)) return { ...receipt };
  return { ...receipt, contentRevision: archivedContentRevision };
}

function confirmedDeliveries(post: PlannerPost): PostDeliveryResult[] {
  return expandAccountHistoryReceipts(post.deliveryResults)
    .filter(({ receipt }) => receipt.status === 'PUBLISHED')
    .map(({ receipt: { supersededAccountReceipts, ...flat } }) => flat);
}

function computeBestTimesMatrix(workspace: BeeloftDatabase, blogId: number, network: string): number[][] {
  const matrix: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const published = workspace.plannerPosts.filter(
    (p) => p.blogId === blogId && p.status === 'PUBLISHED' && p.networks.includes(network as NetworkKey)
  );

  for (const p of published) {
    const dt = new Date(p.scheduledAt);
    if (!Number.isNaN(dt.getTime())) {
      const dayIdx = (dt.getUTCDay() + 6) % 7; // Monday = 0
      const hour = dt.getUTCHours();
      matrix[dayIdx][hour] = Math.min(100, matrix[dayIdx][hour] + 25);
    }
  }

  // Baseline practitioner engagement curve when account has fewer than 5 published posts
  if (published.length < 5) {
    for (let day = 0; day < 7; day += 1) {
      for (let hour = 0; hour < 24; hour += 1) {
        const workWindow = hour >= 8 && hour <= 21 ? 35 : 8;
        const peakLunch = hour >= 11 && hour <= 13 ? 22 : 0;
        const peakEvening = hour >= 18 && hour <= 20 ? 30 : 0;
        const weekdayBonus = day <= 4 ? 10 : 0;
        matrix[day][hour] = Math.max(
          matrix[day][hour],
          Math.min(100, workWindow + peakLunch + peakEvening + weekdayBonus)
        );
      }
    }
  }
  return matrix;
}

export function registerProductionCoreRoutes(
  app: RouteRegistry,
  repo: PlatformRepository
): void {
  // Only a confirmed delivery can supersede a previous delivery. A later failed
  // attempt must not invalidate a successful send that finishes out of order.
  async function finishVerification(
    userId: number, email: string, generation: string | undefined, attempt: number,
    token: string, expiresAt: string, delivered: boolean
  ) {
    const hash = `sha256:${await sha256Hex(token)}`;
    const result = await runAtomicUserMutation(repo, userId, (fresh) => {
      const profile = fresh.workspace.user;
      if (fresh.emailVerified || fresh.email !== email || profile.verificationGeneration !== generation ||
          (profile.verificationDeliveredAttempt ?? 0) >= attempt) {
        return { save: false, value: false };
      }
      if (delivered) {
        profile.verificationDeliveredAttempt = attempt;
        profile.lastDeliveredVerificationToken = hash;
        profile.lastDeliveredVerificationExpiresAt = expiresAt;
        fresh.verificationToken = hash;
        profile.verificationTokenExpiresAt = expiresAt;
        profile.verificationTokenDeliveryPending = false;
        return { save: true, value: true };
      }
      const previous = profile.lastDeliveredVerificationToken;
      const expiry = profile.lastDeliveredVerificationExpiresAt;
      if (!previous || !expiry || Date.parse(expiry) <= Date.now() || !Number.isFinite(Date.parse(expiry))) {
        return { save: false, value: false };
      }
      if (fresh.verificationToken !== hash && fresh.verificationToken !== token) {
        return { save: false, value: fresh.verificationToken === previous };
      }
      fresh.verificationToken = previous;
      profile.verificationTokenExpiresAt = expiry;
      profile.verificationTokenDeliveryPending = false;
      return { save: true, value: true };
    }, { hydration: { chunks: 'none' } });
    return Boolean(result?.value);
  }

  // ==========================================
  // Embeddable Real-Time Web Tracker & Attribution
  // ==========================================
  app.get('/tracker.js', async (req, reply) => {
    const origin = getRequestOrigin(req);
    reply.header('Content-Type', 'application/javascript; charset=utf-8');
    reply.header('Cache-Control', 'public, max-age=300');
    reply.header('Access-Control-Allow-Origin', '*');
    return buildEmbedTrackerScript(origin);
  });

  app.post('/s/collect', async (req, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    // Lets the embed read how long to wait before its bounded retry (#142).
    reply.header('Access-Control-Expose-Headers', 'Retry-After');
    const ipLimit = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:collect:ip:${getClientIp(req)}`,
      maxHits: 120,
      windowSeconds: 60,
      message: 'Too many tracking events from this IP. Please slow down.',
      // The request is still rejected; the brand only learns that its coverage is partial.
      onRejected: (overBy) =>
        noteCollectDrop({ repo, overBy, reason: 'ip', trackingKey: (req.body as Record<string, unknown> | null)?.trackingKey })
    });
    if (ipLimit) return ipLimit;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const trackingKey = typeof body.trackingKey === 'string' ? body.trackingKey.trim() : '';
    if (!trackingKey || !/^[A-Za-z0-9_-]{8,64}$/.test(trackingKey)) {
      reply.code(400);
      return { error: 'Invalid or missing trackingKey.' };
    }

    const keyLimit = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:collect:key:${trackingKey}`,
      maxHits: 600,
      windowSeconds: 60,
      message: 'Tracking key ingestion rate limit reached. Please retry shortly.',
      onRejected: (overBy) => noteCollectDrop({ repo, overBy, reason: 'key', trackingKey })
    });
    if (keyLimit) return keyLimit;

    const brandIdx = await repo.getBrandByTrackingKey(trackingKey);
    if (!brandIdx) {
      reply.code(404);
      return { error: 'Unknown tracking key.' };
    }

    const owner = await repo.getUserById(brandIdx.userId);
    const brand = owner?.workspace.brands.find((b) => b.blogId === brandIdx.blogId && !b.deleted);
    if (!owner || !brand) {
      reply.code(404);
      return { error: 'Target brand unavailable.' };
    }

    const visitorId = sanitizeTrackingIdentifier(body.visitorId, randomToken('vis', 8));
    const sessionId = sanitizeTrackingIdentifier(body.sessionId, randomToken('ses', 8));
    const rawType = typeof body.eventType === 'string' ? body.eventType : 'pageview';
    // A positively identified automated client is stored under its own type: kept for inspection,
    // never counted as a visitor, pageview or click.
    const eventType = isAutomatedClient({ userAgent: req.headers?.['user-agent'], declaredAutomated: body.automated })
      ? ('machine' as const)
      : // `click` is the typed action of a click (outbound link, or a click the site mapped itself).
        rawType === 'session' || rawType === 'event' || rawType === 'click' || rawType === 'telemetry'
        ? rawType
        : 'pageview';

    // `path` is the page the visitor was on. A link destination travels separately as `target` and
    // is kept with the event name, so it can never become an "active page" the tracker never saw.
    const baseName = typeof body.eventName === 'string' ? body.eventName.slice(0, 80) : 'page_view';
    const target =
      typeof body.target === 'string' && /^https?:\/\//i.test(body.target.trim())
        ? sanitizeTelemetryPath(body.target)
        : '';
    const eventName = target ? `${baseName}:${target}`.slice(0, 200) : baseName;

    const recorded = await recordBrandWebEvent({
      repo,
      // The same logical event delivered twice (duplicate request, retry) is stored once.
      id: webEventRowId(brand.blogId, body.eventId),
      blogId: brand.blogId,
      visitorId,
      sessionId,
      eventType,
      eventName,
      path: sanitizeTelemetryPath(body.path),
      utmSource: typeof body.utmSource === 'string' ? body.utmSource.slice(0, 80) : null,
      utmMedium: typeof body.utmMedium === 'string' ? body.utmMedium.slice(0, 80) : null,
      referrer: sanitizeTelemetryReferrer(body.referrer),
      countryCode: req.countryCode || req.headers?.['cf-ipcountry'] || null
    });

    return { ok: true, eventId: recorded.id, duplicate: recorded.duplicate };
  });

  app.post('/s/session', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:telemetry:ip:${getClientIp(req)}`,
      maxHits: 120,
      windowSeconds: 60,
      message: 'Too many telemetry events from this IP. Please slow down.'
    });
    if (rl) return rl;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const visitorId = sanitizeTrackingIdentifier(body.visitorId, randomToken('vis', 8));
    const sessionId = randomToken('ses', 8);
    const nowTs = Math.floor(Date.now() / 1000);
    const authUser = await resolveAuthenticatedUser(req, repo);
    const uidTag = authUser?.userId ?? 0;
    const bmCookie = `BM1$t${nowTs}$u${uidTag}$p1$v${visitorId}$l${nowTs}`;
    const country = resolveCountryName(req.countryCode || req.headers?.['cf-ipcountry']);
    const safePath = sanitizeTelemetryPath(body.path);
    const safeReferrer = sanitizeTelemetryReferrer(body.referral ?? body.referrer);

    const activeBrand = authUser?.workspace.brands.find((b) => !b.deleted);
    await recordBrandWebEvent({
      repo,
      blogId: activeBrand?.blogId ?? 0,
      visitorId,
      sessionId,
      // Producer = dashboard: the app's own session bootstrap, never brand traffic (#130).
      eventType: 'dashboard',
      eventName: 'session_init',
      path: safePath,
      utmSource: typeof body.utmSource === 'string' ? body.utmSource.slice(0, 80) : 'direct',
      utmMedium: typeof body.utmMedium === 'string' ? body.utmMedium.slice(0, 80) : 'none',
      referrer: safeReferrer,
      countryCode: country.code
    });

    reply.setCookie('_bm', bmCookie, {
      path: '/',
      sameSite: 'lax',
      httpOnly: false,
      secure: isHttpsRequest(req),
      maxAge: 365 * 86400
    });

    return {
      sessionId,
      visitorId,
      cookie: bmCookie,
      l_s: typeof body.utmSource === 'string' ? body.utmSource : 'direct',
      l_m: typeof body.utmMedium === 'string' ? body.utmMedium : 'none',
      f_saved: true
    };
  });

  app.post('/s', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:telemetry:ip:${getClientIp(req)}`,
      maxHits: 120,
      windowSeconds: 60,
      message: 'Too many telemetry events from this IP. Please slow down.'
    });
    if (rl) return rl;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const visitorId = sanitizeTrackingIdentifier(body.visitorId, 'vis-anon');
    const sessionId = sanitizeTrackingIdentifier(body.sessionId, 'ses-anon');
    const country = resolveCountryName(req.countryCode || req.headers?.['cf-ipcountry']);
    const authUser = await resolveAuthenticatedUser(req, repo);
    const activeBrand = authUser?.workspace.brands.find((b) => !b.deleted);
    const safePath = sanitizeTelemetryPath(body.path);
    const safeReferrer = sanitizeTelemetryReferrer(body.referral ?? body.referrer);

    const ev = await recordBrandWebEvent({
      repo,
      blogId: activeBrand?.blogId ?? 0,
      visitorId,
      sessionId,
      // Producer = dashboard: SPA route/login/register telemetry, whatever its event name (#130).
      eventType: 'dashboard',
      eventName: typeof body.eventName === 'string' ? body.eventName.slice(0, 80) : 'route_view',
      path: safePath,
      utmSource: typeof body.utmSource === 'string' ? body.utmSource.slice(0, 80) : null,
      utmMedium: typeof body.utmMedium === 'string' ? body.utmMedium.slice(0, 80) : null,
      referrer: safeReferrer,
      countryCode: country.code
    });
    return { ok: true, id: ev.id };
  });

  app.post('/p', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:telemetry:ip:${getClientIp(req)}`,
      maxHits: 120,
      windowSeconds: 60,
      message: 'Too many telemetry events from this IP. Please slow down.'
    });
    if (rl) return rl;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const visitorId = typeof body.visitorId === 'string' ? body.visitorId.slice(0, 64) : 'vis-anon';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : 'ses-anon';
    const country = resolveCountryName(req.countryCode || req.headers?.['cf-ipcountry']);
    const id = randomToken('wev', 8);
    await repo.insertWebEvent({
      id,
      blogId: 0,
      visitorId,
      sessionId,
      eventType: 'telemetry',
      path: sanitizeTelemetryPath(body.path),
      eventName: typeof body.eventName === 'string' ? body.eventName.slice(0, 80) : 'product_action',
      utmSource: null,
      utmMedium: null,
      referrer: null,
      countryCode: country.code,
      countryName: country.name,
      createdAt: new Date().toISOString()
    });
    return { ok: true, id };
  });

  app.get('/s/apvid/:vid', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };

    const { vid } = req.params as { vid: string };
    const q = (req.query ?? {}) as { blogId?: string };
    const accessibleBlogIds = await listAccessibleBlogIds(repo, user);
    let targetBlogIds = accessibleBlogIds;

    if (q.blogId !== undefined && String(q.blogId).trim() !== '') {
      const requestedId = Number(q.blogId);
      if (!Number.isFinite(requestedId) || !accessibleBlogIds.includes(requestedId)) {
        reply.code(404);
        return { error: 'Brand not found.' };
      }
      targetBlogIds = [requestedId];
    }

    const rows = await repo.listVisitorEvents(targetBlogIds, vid, 50);
    return {
      visitorId: vid,
      events: rows.map((r) => ({
        id: r.id,
        visitorId: r.visitorId,
        sessionId: r.sessionId,
        type: r.eventType,
        path: sanitizeTelemetryPath(r.path),
        eventName: r.eventName,
        utmSource: r.utmSource,
        utmMedium: r.utmMedium,
        referral: sanitizeTelemetryReferrer(r.referrer),
        timestamp: r.createdAt
      }))
    };
  });

  app.get('/api/v2/attribution/recent', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const accessibleBlogIds = await listAccessibleBlogIds(repo, user);
    const liveRows = await repo.listRecentBrandEvents(accessibleBlogIds, 15);
    const seen = new Set<string>();
    const combined = liveRows.map((r) => {
      seen.add(r.id);
      return {
        id: r.id,
        visitorId: r.visitorId,
        sessionId: r.sessionId,
        type:
          r.eventType === 'session' || (r.eventType === 'dashboard' && r.eventName === 'session_init')
            ? ('session' as const)
            : r.eventType === 'telemetry'
              ? ('telemetry' as const)
              : ('event' as const),
        path: sanitizeTelemetryPath(r.path),
        eventName: r.eventName,
        utmSource: r.utmSource,
        utmMedium: r.utmMedium,
        referral: sanitizeTelemetryReferrer(r.referrer),
        timestamp: r.createdAt
      };
    });
    if (combined.length < 15) {
      for (const legacy of user.workspace.attributionEvents) {
        if (seen.has(legacy.id)) continue;
        combined.push({
          ...legacy,
          path: sanitizeTelemetryPath(legacy.path),
          referral: sanitizeTelemetryReferrer(legacy.referral)
        });
        if (combined.length >= 15) break;
      }
    }
    return { data: combined.slice(0, 15) };
  });

  // ==========================================
  // Healthcheck, Readiness & Multi-User Authentication
  // ==========================================
  app.get('/api/admin/healthcheck', async () => true);

  app.get('/api/v2/auth/config', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { siteKey, secretKey, misconfigured } = getTurnstileConfig(req.env);
    if (misconfigured) {
      reply.code(503);
      return { error: 'Human verification is temporarily unavailable.' };
    }
    const enabled = Boolean(siteKey && secretKey);
    const meta = await repo.getGlobalMeta();
    return {
      turnstileEnabled: enabled,
      turnstileSiteKey: enabled ? siteKey : null,
      socialProviders: getAvailableSocialAuthProviders(req.env, meta)
    };
  });

  app.get('/api/v2/system/readiness', async (req) => {
    const declaredRevision = req.env?.APP_REVISION?.trim();
    const revision = declaredRevision && /^[a-f0-9]{40}$/i.test(declaredRevision) ? declaredRevision : null;
    const caller = await resolveAuthenticatedUser(req, repo, { chunks: 'none' });
    if (caller?.role !== 'ADMIN') {
      return {
        ok: true,
        domain: 'voution.com',
        ...(revision ? { revision } : {})
      };
    }
    const env = req.env;
    const meta = await repo.getGlobalMeta();
    return {
      ok: true,
      domain: 'voution.com',
      revision,
      turnstileConfigOk: !getTurnstileConfig(env).misconfigured,
      storageDriver: repo.driver,
      d1Bound: Boolean(env?.DB),
      r2Bound: Boolean(env?.MEDIA_BUCKET),
      aiBound: Boolean(env?.AI || summarizeEffectiveAiConfig(env, meta).hasApiKey),
      emailConfigured: Boolean(env?.RESEND_API_KEY || env?.MAILCHANNELS_API_KEY || env?.SMTP_RELAY_URL),
      billingProviders: {
        midtrans: Boolean(env?.MIDTRANS_SERVER_KEY),
        stripe: Boolean(env?.STRIPE_SECRET_KEY)
      }
    };
  });

  app.get('/api/admin/userstatus', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    await repo.incrementApiCallCounter();

    const meta = await repo.getGlobalMeta();
    const accessibleBrands = await listAccessibleBrands(repo, user);
    const safeUser = presentSafeUserProfile(user.workspace.user);
    return {
      ...safeUser,
      emailVerified: user.emailVerified,
      role: user.role,
      brandLimit: user.role === 'ADMIN' ? UNLIMITED_BRAND_LIMIT : safeUser.brandLimit,
      validUntil: user.role === 'ADMIN' ? '2099-12-31T23:59:59.000Z' : safeUser.validUntil,
      features: resolveEffectiveFeatures(
        meta.featureFlags,
        user.workspace.user.features,
        user.role
      ),
      brands: accessibleBrands
    };
  });

  app.post('/api/v2/auth/register', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:register:${clientIp}`,
      maxHits: 3,
      windowSeconds: 3600,
      message: 'Too many registration attempts from this network. Please wait before trying again.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      name?: unknown;
      email?: unknown;
      password?: unknown;
      plan?: unknown;
      referralCode?: unknown;
      cfTurnstileToken?: unknown;
      'cf-turnstile-response'?: unknown;
    };
    const checkedName = sanitizeDisplayName(body.name, {
      minLen: 2,
      maxLen: 80,
      label: 'Full name'
    });
    if (!checkedName.ok) {
      reply.code(400);
      return { error: checkedName.error };
    }
    const name = checkedName.value;
    const rawEmail = readStringField(body.email);
    if (/[\x00-\x1f\x7f]/.test(rawEmail)) {
      reply.code(400);
      return { error: 'Please provide a valid email address.' };
    }
    const email = rawEmail.trim().toLowerCase();
    const password = readStringField(body.password);

    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      reply.code(400);
      return { error: 'Please provide a valid email address.' };
    }
    const pwdPolicy = validatePasswordPolicy(password);
    if (!pwdPolicy.ok) {
      reply.code(400);
      return { error: pwdPolicy.error };
    }

    const turnstileCheck = await verifyTurnstileToken({
      env: req.env,
      token: body['cf-turnstile-response'] ?? body.cfTurnstileToken,
      expectedAction: 'signup',
      clientIp: getClientAddress(req)
    });
    if (!turnstileCheck.ok) {
      reply.code(turnstileCheck.status);
      return { error: turnstileCheck.error };
    }

    const existing = await repo.getUserByEmail(email);
    if (existing) {
      reply.code(409);
      return { error: 'An account with this email address already exists. Please sign in.' };
    }

    const { userId, blogId } = await repo.allocateIds();
    const { hashHex, saltHex } = await hashPassword(password);
    // SEC-11 & SEC-16: Do not issue a usable static API token until email is verified and the user
    // explicitly generates/rotates one in Settings (shown once).
    const apiToken = `${UNISSUED_API_TOKEN_PREFIX}${userId}:${randomToken('', 12)}`;
    const verificationToken = randomToken('vrf', 18);
    const origin = getRequestOrigin(req);

    // Public signup always creates a standard unverified USER on the configured free trial
    const initialPlan: UserProfile['plan'] = NEW_USER_TRIAL_PLAN;

    const workspace = createCleanUserWorkspace({
      userId,
      blogId,
      email,
      name,
      apiToken: '',
      plan: initialPlan,
      startTrial: true,
      isAdmin: false,
      emailVerified: false,
      origin
    });
    workspace.user.emailEverVerified = false;
    workspace.user.verificationGeneration = randomToken('gen', 16);
    workspace.user.verificationAttempt = 1;
    workspace.user.verificationTokenDeliveryPending = true;
    workspace.user.verificationTokenExpiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();

    // Record referral attribution but credit the referrer only once the new user verifies their email
    const rawReferral = readStringField(body.referralCode).trim();
    if (rawReferral && /^BM\d+$/i.test(rawReferral)) {
      const refUid = Number(rawReferral.slice(2));
      if (refUid && refUid !== userId) {
        workspace.affiliation.pendingReferrerUserId = refUid;
        workspace.affiliation.referralCredited = false;
      }
    }

    const nowIso = new Date().toISOString();
    const newUser: UserAccountRow = {
      userId,
      email,
      name,
      passwordHash: hashHex,
      passwordSalt: saltHex,
      apiToken,
      totpSecret: null,
      totpEnabled: false,
      plan: initialPlan,
      status: 'ACTIVE',
      emailVerified: false,
      verificationToken,
      role: 'USER',
      workspace,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    try {
      await repo.saveUser(newUser);
    } catch (error) {
      // Another registration can commit after our initial availability check.
      if (!(await repo.getUserByEmail(email))) throw error;
      reply.code(409);
      return { error: 'An account with this email address already exists. Please sign in.' };
    }

    const verifyUrl = `${origin}/activate-user?token=${encodeURIComponent(verificationToken)}`;
    const safeName = escapeHtml(name);
    const emailDelivery = await sendTransactionalEmail(req.env, {
      to: email,
      subject: 'Verify your Voution account (14-day Growth free trial active)',
      text: `Welcome to Voution, ${name}.\n\nYour 14-day Growth free trial is now active.\nVerify your email address by opening:\n${verifyUrl}`,
      html: renderBrandedEmailHtml({
        origin,
        heading: 'Welcome to Voution',
        bodyHtml: `<p style="margin:0 0 10px;">Welcome to <strong>Voution</strong>, ${safeName}. Your <strong>14-day Growth free trial</strong> is now active.</p><p style="margin:0;">Confirm your email address below to unlock verified account ownership across your workspace.</p>`,
        ctaLabel: 'Verify your email address',
        ctaUrl: verifyUrl,
        footerNote: 'You received this email because a new Voution workspace was created with this address.'
      })
    });

    if (emailDelivery.delivered) {
      await finishVerification(userId, email, workspace.user.verificationGeneration, 1,
        verificationToken, workspace.user.verificationTokenExpiresAt, true);
    }
    await issueUserSession({ repo, req, reply, userId });
    const safeUser = presentSafeUserProfile(workspace.user);
    const requestedPlan = readStringField(body.plan);
    return {
      ok: true,
      user: safeUser,
      primaryBlogId: blogId,
      requestedUpgradePlan:
        requestedPlan && requestedPlan !== 'FREE' && requestedPlan !== NEW_USER_TRIAL_PLAN
          ? requestedPlan
          : null,
      verificationEmailSent: emailDelivery.delivered
    };
  });

  app.post('/api/v2/auth/login', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:login:${clientIp}`,
      maxHits: 20,
      windowSeconds: 900,
      message: 'Too many sign-in attempts. Please wait 15 minutes before trying again.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      email?: unknown;
      password?: unknown;
      totpCode?: unknown;
      cfTurnstileToken?: unknown;
      'cf-turnstile-response'?: unknown;
    };
    const email = readStringField(body.email).trim().toLowerCase();
    const password = readStringField(body.password);
    const totpCode = readStringField(body.totpCode);

    if (!email || !password) {
      reply.code(400);
      return { error: 'Email and password are required.' };
    }

    const turnstileCheck = await verifyTurnstileToken({
      env: req.env,
      token: body['cf-turnstile-response'] ?? body.cfTurnstileToken,
      expectedAction: 'login',
      clientIp: getClientAddress(req)
    });
    if (!turnstileCheck.ok) {
      reply.code(turnstileCheck.status);
      return { error: turnstileCheck.error };
    }

    // SEC-12: Charge per-account sign-in rate limit AFTER human verification (Turnstile) so
    // failed bot challenges cannot lock out a legitimate user's shared account quota.
    const emailHash = await sha256Hex(email);
    const acctRl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:login:acct:${emailHash}`,
      maxHits: 15,
      windowSeconds: 900,
      message: 'Too many sign-in attempts for this account. Please wait 15 minutes before trying again.'
    });
    if (acctRl) return acctRl;

    const user = await repo.getUserByEmail(email);
    if (!user) {
      await verifyDummyPassword(password);
      reply.code(401);
      return { error: 'Invalid email address or password.' };
    }

    const validPwd = await verifyPassword(password, user.passwordHash, user.passwordSalt);
    if (!validPwd) {
      reply.code(401);
      return { error: 'Invalid email address or password.' };
    }
    if (user.status !== 'ACTIVE') {
      reply.code(403);
      return { error: 'This account is currently suspended.' };
    }

    let acceptedTotpStep: number | null = null;
    if (user.totpEnabled && user.totpSecret) {
      if (!totpCode) {
        return { ok: false, requiresTwoFactor: true };
      }
      // SEC-12: Per-account TOTP verification rate limit
      const totpRl = await enforceRateLimit({
        repo,
        reply,
        bucketKey: `rl:totp:u:${user.userId}`,
        maxHits: 5,
        windowSeconds: 900,
        message: 'Too many two-factor verification attempts. Please wait 15 minutes before trying again.'
      });
      if (totpRl) return totpRl;
      const otpCheck = await verifyTotpCodeWithStep(
        user.totpSecret,
        totpCode,
        1,
        Date.now(),
        typeof user.workspace.user.lastTotpStep === 'number' ? user.workspace.user.lastTotpStep : null
      );
      if (!otpCheck.ok || otpCheck.step === null) {
        reply.code(401);
        return { error: 'Invalid two-factor authentication code.' };
      }
      acceptedTotpStep = otpCheck.step;
    }

    const verifiedHash = user.passwordHash;
    const verifiedSalt = user.passwordSalt;
    const verifiedTotpEnabled = Boolean(user.totpEnabled);
    const verifiedTotpSecret = user.totpSecret ?? null;
    const shouldUpgradeHash = needsPasswordRehash(verifiedHash);
    if (shouldUpgradeHash || acceptedTotpStep !== null) {
      const upgraded = shouldUpgradeHash ? await hashPassword(password) : null;
      const recorded = await runAtomicUserMutation(
        repo,
        user.userId,
        async (fresh) => {
          if (
            Boolean(fresh.totpEnabled) !== verifiedTotpEnabled ||
            (fresh.totpSecret ?? null) !== verifiedTotpSecret
          ) {
            return { save: false, value: { replayed: false, staleCredential: true } };
          }
          let passwordChangedDuringLogin = false;
          if (fresh.passwordHash !== verifiedHash || fresh.passwordSalt !== verifiedSalt) {
            const stillMatches = await verifyPassword(password, fresh.passwordHash, fresh.passwordSalt);
            if (!stillMatches) {
              return { save: false, value: { replayed: false, staleCredential: true } };
            }
            passwordChangedDuringLogin = true;
          }
          if (acceptedTotpStep !== null) {
            const prevStep =
              typeof fresh.workspace.user.lastTotpStep === 'number'
                ? fresh.workspace.user.lastTotpStep
                : null;
            if (prevStep !== null && acceptedTotpStep <= prevStep) {
              return { save: false, value: { replayed: true, staleCredential: false } };
            }
            fresh.workspace.user.lastTotpStep = acceptedTotpStep;
          }
          const applyUpgrade = Boolean(upgraded && !passwordChangedDuringLogin && needsPasswordRehash(fresh.passwordHash));
          if (applyUpgrade && upgraded) {
            fresh.passwordHash = upgraded.hashHex;
            fresh.passwordSalt = upgraded.saltHex;
          }
          const shouldSave = applyUpgrade || acceptedTotpStep !== null;
          return { save: shouldSave, value: { replayed: false, staleCredential: false } };
        },
        { initialUser: user, hydration: { chunks: 'none' } }
      );
      if (recorded?.value?.staleCredential) {
        reply.code(401);
        return { error: 'Credentials changed while signing in. Please sign in again.' };
      }
      if (recorded?.value?.replayed) {
        reply.code(401);
        return { error: 'This two-factor authentication code was already used. Wait for the next code.' };
      }
    }

    await issueUserSession({ repo, req, reply, userId: user.userId });
    const primaryBlogId = user.workspace.brands.find((b) => !b.deleted)?.blogId ?? 0;
    const safeUser = presentSafeUserProfile(user.workspace.user);
    return { ok: true, user: safeUser, primaryBlogId };
  });

  app.post('/api/v2/auth/logout', async (req, reply) => {
    if (req.headers?.origin && !assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    await destroyUserSession({ repo, req, reply });
    return { ok: true };
  });

  app.post('/api/v2/auth/logout-all', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return { error: 'Signing out all sessions requires an active browser session.' };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    await repo.deleteUserSessions(auth.user.userId);
    await destroyUserSession({ repo, req, reply });
    return { ok: true };
  });

  const OAUTH_LOGIN_STATE_COOKIE = '_bm_oauth_login_state';
  const OAUTH_2FA_COOKIE = '_bm_oauth_2fa';

  const upsertSocialIdentity = (
    user: UserAccountRow,
    profile: VerifiedSocialProfile,
    nowIso: string
  ) => {
    const existingList = Array.isArray(user.workspace.user.socialIdentities)
      ? [...user.workspace.user.socialIdentities]
      : [];
    const idx = existingList.findIndex(
      (item) =>
        item.provider === profile.provider && item.providerUserId === profile.providerUserId
    );
    const nextEntry = {
      provider: profile.provider,
      providerUserId: profile.providerUserId,
      email: profile.email,
      displayName: profile.name,
      linkedAt: idx >= 0 ? existingList[idx].linkedAt : nowIso
    };
    if (idx >= 0) {
      existingList[idx] = nextEntry;
    } else {
      existingList.push(nextEntry);
    }
    user.workspace.user.socialIdentities = existingList;
  };

  app.get('/api/v2/auth/oauth/:provider/start', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:oauth-auth-start:${clientIp}`,
      maxHits: 30,
      windowSeconds: 900,
      message: 'Too many social sign-in attempts. Please wait a few minutes and try again.'
    });
    if (rl) return rl;

    const paramsObj = (req.params ?? {}) as { provider?: string };
    const q = (req.query ?? {}) as Record<string, unknown>;
    const origin = getRequestOrigin(req);
    const mode = q.mode === 'register' ? 'register' : 'login';
    const fallbackRoute = mode === 'register' ? '/register' : '/login';
    const provider = parseSocialAuthProvider(paramsObj.provider);
    if (!provider) {
      return {
        __redirectResponse: true as const,
        __redirectUrl: `${origin}${fallbackRoute}?oauthError=${encodeURIComponent('Unsupported sign-in provider.')}`
      };
    }

    const meta = await repo.getGlobalMeta();
    const creds = resolveSocialAuthCredentials(provider, req.env, meta);
    if (!creds.clientId || !creds.clientSecret) {
      return {
        __redirectResponse: true as const,
        __redirectUrl: `${origin}${fallbackRoute}?oauthError=${encodeURIComponent(`${provider.charAt(0).toUpperCase() + provider.slice(1)} sign-in is not configured yet.`)}`
      };
    }

    const state = randomToken('sauth', 24);
    const codeVerifier = randomToken('pkce', 32);
    const codeChallenge = await sha256Base64Url(codeVerifier);
    const safeNext = sanitizePostAuthRedirectPath(q.next);
    const rawRef = readStringField(q.ref).trim();
    const safeRef = /^BM\d+$/i.test(rawRef) ? rawRef.toUpperCase() : null;
    const rawPlan = readStringField(q.plan).trim().toUpperCase();
    const safePlan =
      rawPlan === 'STARTER' || rawPlan === 'ADVANCED' || rawPlan === 'ENTERPRISE_CUSTOM'
        ? rawPlan
        : null;

    await repo.saveOAuthState({
      state,
      userId: 0,
      blogId: 0,
      network: `auth_${provider}` as unknown as NetworkKey,
      codeVerifier: JSON.stringify({
        cv: codeVerifier,
        next: safeNext,
        ref: safeRef,
        plan: safePlan,
        mode
      }),
      redirectOrigin: origin,
      createdAt: new Date().toISOString()
    });

    const stateHash = await sha256Hex(state);
    reply.setCookie(OAUTH_LOGIN_STATE_COOKIE, stateHash, {
      path: '/api/v2/auth/oauth',
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req),
      maxAge: 600
    });
    reply.header('Cache-Control', 'no-store');

    const authorizeUrl = buildSocialAuthorizeUrl({
      provider,
      clientId: creds.clientId,
      origin,
      state,
      codeChallenge,
      env: req.env
    });
    return { __redirectResponse: true as const, __redirectUrl: authorizeUrl };
  });

  app.get('/api/v2/auth/oauth/:provider/callback', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:oauth-auth-cb:${clientIp}`,
      maxHits: 40,
      windowSeconds: 900,
      message: 'Too many social sign-in callbacks. Please try again shortly.'
    });
    if (rl) return rl;

    const paramsObj = (req.params ?? {}) as { provider?: string };
    const q = (req.query ?? {}) as Record<string, unknown>;
    const origin = getRequestOrigin(req);
    const cookieStateHash = getCookieValue(req, OAUTH_LOGIN_STATE_COOKIE) || '';
    reply.clearCookie(OAUTH_LOGIN_STATE_COOKIE, {
      path: '/api/v2/auth/oauth',
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req)
    });
    reply.header('Cache-Control', 'no-store');

    const failRedirect = (message: string, targetPath = '/login') => ({
      __redirectResponse: true as const,
      __redirectUrl: `${origin}${targetPath}?oauthError=${encodeURIComponent(message)}`
    });

    const provider = parseSocialAuthProvider(paramsObj.provider);
    if (!provider) {
      return failRedirect('Unsupported sign-in provider.');
    }

    const providerError = readStringField(q.error_description || q.error).trim();
    if (providerError) {
      return failRedirect(
        providerError === 'access_denied'
          ? 'Sign-in was cancelled.'
          : `Provider returned an error: ${providerError.slice(0, 140)}`
      );
    }

    const state = readStringField(q.state).trim();
    const code = readStringField(q.code).trim();
    if (!state || !code || !cookieStateHash) {
      return failRedirect('Sign-in session expired or missing. Please try again.');
    }

    const expectedHash = await sha256Hex(state);
    if (!timingSafeEqualStr(cookieStateHash, expectedHash)) {
      return failRedirect('Invalid sign-in state cookie. Please start sign-in again.');
    }

    const savedState = await repo.consumeOAuthState(state);
    if (!savedState || String(savedState.network) !== `auth_${provider}`) {
      return failRedirect('Sign-in link expired or was already used. Please try again.');
    }

    let stateMeta: {
      cv?: string;
      next?: string | null;
      ref?: string | null;
      plan?: string | null;
      mode?: string;
    } = {};
    try {
      stateMeta = JSON.parse(savedState.codeVerifier || '{}') as typeof stateMeta;
    } catch {
      stateMeta = {};
    }
    const fallbackRoute = stateMeta.mode === 'register' ? '/register' : '/login';
    const meta = await repo.getGlobalMeta();

    const exchanged = await exchangeSocialAuthCode({
      provider,
      code,
      codeVerifier: stateMeta.cv || '',
      origin: savedState.redirectOrigin || origin,
      env: req.env,
      globalMeta: meta
    });
    if (!exchanged.ok) {
      return failRedirect(exchanged.error, fallbackRoute);
    }

    const profile = exchanged.profile;
    const nowIso = new Date().toISOString();
    const safeNext = sanitizePostAuthRedirectPath(stateMeta.next);
    const existingUser = await repo.getUserByEmail(profile.email);

    if (existingUser) {
      if (existingUser.status !== 'ACTIVE') {
        return failRedirect('This account is currently suspended.', '/login');
      }

      const primaryBlogId = existingUser.workspace.brands.find((b) => !b.deleted)?.blogId ?? 0;

      // Never bypass TOTP 2FA on an established account (verified now, previously verified, or a
      // pre-rollout TOTP-enrolled account whose verification history is unknown). Only a known
      // never-verified account (emailEverVerified === false) or an unverified account without TOTP
      // is eligible for SEC-11 squatter neutralization below.
      const hasUnknownHistoryTotp =
        !existingUser.emailVerified &&
        existingUser.workspace.user.emailEverVerified === undefined &&
        Boolean(existingUser.totpEnabled && existingUser.totpSecret);
      const isEstablishedAccount = Boolean(
        existingUser.emailVerified ||
          existingUser.workspace.user.emailEverVerified === true ||
          hasUnknownHistoryTotp
      );
      const issueOAuth2faChallenge = async () => {
        const challengeToken = randomToken('sauth2fa', 24);
        await repo.saveOAuthState({
          state: challengeToken,
          userId: existingUser.userId,
          blogId: primaryBlogId,
          network: `auth2fa_${provider}` as unknown as NetworkKey,
          codeVerifier: JSON.stringify({
            next: safeNext,
            provider,
            attempts: 0,
            profile
          }),
          redirectOrigin: savedState.redirectOrigin || origin,
          createdAt: nowIso
        });
        reply.setCookie(OAUTH_2FA_COOKIE, await sha256Hex(challengeToken), {
          path: '/api/v2/auth/oauth',
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttpsRequest(req),
          maxAge: 300
        });
        return {
          __redirectResponse: true as const,
          __redirectUrl: `${origin}/login?oauth2fa=${encodeURIComponent(challengeToken)}&provider=${encodeURIComponent(provider)}`
        };
      };
      if (isEstablishedAccount && existingUser.totpEnabled && existingUser.totpSecret) {
        return issueOAuth2faChallenge();
      }

      // SEC-11: If a never-verified account existed with this email, neutralize any pre-squatted
      // password, sessions, static API token, OAuth 2.1 grants, and TOTP enrollment.
      // An established account that only changed its email keeps its existing credentials intact.
      const wasNeverVerified = !isEstablishedAccount;
      const lockedPwd = wasNeverVerified ? await hashPassword(randomToken('oauth_pwd', 28)) : null;
      const profileEmailLower = profile.email.trim().toLowerCase();

      const claimOutcome = await runAtomicUserMutation(
        repo,
        existingUser.userId,
        (fresh) => {
          const freshUnknownHistoryTotp =
            !fresh.emailVerified &&
            fresh.workspace.user.emailEverVerified === undefined &&
            Boolean(fresh.totpEnabled && fresh.totpSecret);
          const freshEstablished = Boolean(
            fresh.emailVerified ||
              fresh.workspace.user.emailEverVerified === true ||
              freshUnknownHistoryTotp
          );
          if (freshEstablished && fresh.totpEnabled && fresh.totpSecret) {
            return { save: false, value: { require2fa: true as const, neutralized: false } };
          }
          upsertSocialIdentity(fresh, profile, nowIso);
          // Bind email verification strictly to the account's current email address inside the mutation.
          const profileEmailMatches = fresh.email.trim().toLowerCase() === profileEmailLower;
          const freshNeverVerified = !freshEstablished;
          let neutralized = false;
          if (profileEmailMatches && !fresh.emailVerified) {
            fresh.emailVerified = true;
            fresh.workspace.user.emailVerified = true;
            fresh.workspace.user.emailEverVerified = true;
            fresh.verificationToken = null;
            if (freshNeverVerified) {
              neutralized = true;
              if (lockedPwd) {
                fresh.passwordHash = lockedPwd.hashHex;
                fresh.passwordSalt = lockedPwd.saltHex;
              }
              fresh.apiToken = `${REVOKED_API_TOKEN_PREFIX}${fresh.userId}:${randomToken('', 12)}`;
              fresh.workspace.user.apiToken = '';
              fresh.workspace.user.apiTokenPrefix = null;
              fresh.workspace.user.apiTokenCreatedAt = null;
              fresh.workspace.user.apiTokenLastUsedAt = null;
              fresh.workspace.user.apiTokenExpiresAt = null;
              fresh.totpEnabled = false;
              fresh.totpSecret = null;
              fresh.workspace.user.totpEnabled = false;
              for (const grant of fresh.workspace.mcpOAuthGrants ?? []) {
                if (!grant.revokedAt) {
                  grant.revokedAt = nowIso;
                  grant.revokeReason = 'Revoked when verified owner claimed pre-registered unverified account.';
                }
              }
            }
          } else if (fresh.emailVerified && !fresh.workspace.user.emailEverVerified) {
            fresh.workspace.user.emailEverVerified = true;
          }
          return { save: true, value: { require2fa: false as const, neutralized } };
        },
        { initialUser: existingUser }
      );
      if (claimOutcome?.value.require2fa) {
        return issueOAuth2faChallenge();
      }
      if (claimOutcome?.value.neutralized) {
        await repo.deleteUserSessions(existingUser.userId);
      }

      await issueUserSession({ repo, req, reply, userId: existingUser.userId });
      const dest =
        safeNext || (primaryBlogId ? `/evolution/brandSummary?blogId=${primaryBlogId}` : '/evolution/brandSummary');
      return { __redirectResponse: true as const, __redirectUrl: `${origin}${dest}` };
    }

    // Create a new verified workspace for first-time social sign-in.
    const regLimit = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:register:${clientIp}`,
      maxHits: 3,
      windowSeconds: 3600,
      message: 'Too many new accounts created from this network. Please wait before trying again.'
    });
    if (regLimit) {
      return failRedirect(regLimit.error, fallbackRoute);
    }

    const { userId, blogId } = await repo.allocateIds();
    const { hashHex, saltHex } = await hashPassword(randomToken('oauth_pwd', 28));
    const apiToken = `${UNISSUED_API_TOKEN_PREFIX}${userId}:${randomToken('', 12)}`;
    const initialPlan: UserProfile['plan'] = NEW_USER_TRIAL_PLAN;

    const workspace = createCleanUserWorkspace({
      userId,
      blogId,
      email: profile.email,
      name: profile.name,
      apiToken: '',
      plan: initialPlan,
      startTrial: true,
      isAdmin: false,
      emailVerified: true,
      origin: savedState.redirectOrigin || origin
    });

    workspace.user.emailEverVerified = true;
    const newUser: UserAccountRow = {
      userId,
      email: profile.email,
      name: profile.name,
      passwordHash: hashHex,
      passwordSalt: saltHex,
      apiToken,
      totpSecret: null,
      totpEnabled: false,
      plan: initialPlan,
      status: 'ACTIVE',
      emailVerified: true,
      verificationToken: null,
      role: 'USER',
      workspace,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    upsertSocialIdentity(newUser, profile, nowIso);
    await repo.saveUser(newUser);

    if (stateMeta.ref && /^BM\d+$/i.test(stateMeta.ref)) {
      const refUid = Number(stateMeta.ref.slice(2));
      if (refUid && refUid !== userId) {
        await runAtomicUserMutation(repo, refUid, (refFresh) => {
          refFresh.workspace.affiliation.signups += 1;
          return { save: true, value: true };
        });
      }
    }

    await issueUserSession({ repo, req, reply, userId });
    const upgradePlan =
      stateMeta.plan && stateMeta.plan !== 'FREE' && stateMeta.plan !== NEW_USER_TRIAL_PLAN
        ? stateMeta.plan
        : null;
    const dest = upgradePlan
      ? `/user-settings/plan?blogId=${blogId}&upgrade=${encodeURIComponent(upgradePlan)}`
      : safeNext || `/evolution/brandSummary?blogId=${blogId}`;
    return { __redirectResponse: true as const, __redirectUrl: `${origin}${dest}` };
  });

  app.post('/api/v2/auth/oauth/complete-2fa', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:login:${clientIp}`,
      maxHits: 20,
      windowSeconds: 900,
      message: 'Too many sign-in attempts. Please wait 15 minutes before trying again.'
    });
    if (rl) return rl;

    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as { challengeToken?: unknown; totpCode?: unknown };
    const challengeToken = readStringField(body.challengeToken).trim();
    const totpCode = readStringField(body.totpCode).trim();
    const cookieHash = getCookieValue(req, OAUTH_2FA_COOKIE) || '';
    if (!challengeToken || !totpCode || !cookieHash) {
      reply.code(400);
      return { error: 'Two-factor verification code and active challenge session are required.' };
    }

    if (!timingSafeEqualStr(cookieHash, await sha256Hex(challengeToken))) {
      reply.code(401);
      return { error: 'Your two-factor sign-in challenge expired. Please sign in again.' };
    }

    const saved = await repo.consumeOAuthState(challengeToken);
    if (!saved || !String(saved.network).startsWith('auth2fa_')) {
      reply.code(401);
      return { error: 'Your two-factor sign-in challenge expired. Please sign in again.' };
    }
    const createdMs = Date.parse(saved.createdAt);
    const challengeDeadlineMs = createdMs + 5 * 60 * 1000;
    if (!Number.isFinite(createdMs) || Date.now() > challengeDeadlineMs) {
      reply.clearCookie(OAUTH_2FA_COOKIE, {
        path: '/api/v2/auth/oauth',
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsRequest(req)
      });
      reply.code(401);
      return { error: 'Your two-factor sign-in challenge expired. Please sign in again.' };
    }

    let meta2fa: {
      next?: string | null;
      provider?: string;
      attempts?: number;
      profile?: VerifiedSocialProfile;
    } = {};
    try {
      meta2fa = JSON.parse(saved.codeVerifier || '{}') as typeof meta2fa;
    } catch {
      meta2fa = {};
    }

    const user = await repo.getUserById(saved.userId);
    if (!user || user.status !== 'ACTIVE' || !user.totpEnabled || !user.totpSecret) {
      reply.code(401);
      return { error: 'Unable to complete two-factor sign-in.' };
    }

    // SEC-12: Per-account TOTP verification rate limit; preserve the challenge on 429 ONLY if
    // the cooldown fits within the challenge's remaining 5-minute lifetime, otherwise tell the user to restart.
    const totpRl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:totp:u:${user.userId}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many two-factor verification attempts. Please wait 15 minutes before trying again.'
    });
    if (totpRl) {
      const remainingChallengeMs = challengeDeadlineMs - Date.now();
      const retryWaitMs = (totpRl.retryAfterSeconds ?? 900) * 1000;
      if (remainingChallengeMs <= 0 || retryWaitMs >= remainingChallengeMs) {
        reply.clearCookie(OAUTH_2FA_COOKIE, {
          path: '/api/v2/auth/oauth',
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttpsRequest(req)
        });
        return {
          code: 'OAUTH_2FA_RESTART_REQUIRED',
          restartRequired: true,
          error:
            'Too many two-factor verification attempts. This sign-in challenge will expire before the cooldown ends; please wait and restart social sign-in.'
        };
      }
      await repo.saveOAuthState(saved);
      const waitSec = Math.max(1, Math.ceil(retryWaitMs / 1000));
      const waitText =
        waitSec >= 60
          ? `${Math.ceil(waitSec / 60)} minute${Math.ceil(waitSec / 60) === 1 ? '' : 's'}`
          : `${waitSec} second${waitSec === 1 ? '' : 's'}`;
      return {
        ...totpRl,
        error: `Too many two-factor verification attempts. Please wait ${waitText} before trying again.`
      };
    }

    const otpCheck = await verifyTotpCodeWithStep(
      user.totpSecret,
      totpCode,
      1,
      Date.now(),
      typeof user.workspace.user.lastTotpStep === 'number' ? user.workspace.user.lastTotpStep : null
    );
    if (!otpCheck.ok || otpCheck.step === null) {
      const nextAttempts = (Number(meta2fa.attempts) || 0) + 1;
      if (nextAttempts < 5) {
        await repo.saveOAuthState({
          ...saved,
          codeVerifier: JSON.stringify({ ...meta2fa, attempts: nextAttempts })
        });
      } else {
        reply.clearCookie(OAUTH_2FA_COOKIE, {
          path: '/api/v2/auth/oauth',
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttpsRequest(req)
        });
      }
      reply.code(401);
      return { error: 'Invalid two-factor authentication code.' };
    }

    const acceptedStep = otpCheck.step;
    const nowIso = new Date().toISOString();
    const profileEmailLower = meta2fa.profile?.email.trim().toLowerCase() ?? '';
    const commit2fa = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const prevStep =
          typeof fresh.workspace.user.lastTotpStep === 'number'
            ? fresh.workspace.user.lastTotpStep
            : null;
        if (prevStep !== null && acceptedStep <= prevStep) {
          return { save: false, value: { replayed: true } };
        }
        fresh.workspace.user.lastTotpStep = acceptedStep;
        if (meta2fa.profile) {
          upsertSocialIdentity(fresh, meta2fa.profile, nowIso);
          // Bind social email verification strictly to the account's current email address so a
          // concurrent email change before 2FA completion can never mark the new address verified.
          const profileEmailMatches = fresh.email.trim().toLowerCase() === profileEmailLower;
          const eligibleForReverify =
            fresh.workspace.user.emailEverVerified === true ||
            (fresh.workspace.user.emailEverVerified === undefined &&
              Boolean(fresh.totpEnabled && fresh.totpSecret));
          if (profileEmailMatches && !fresh.emailVerified && eligibleForReverify) {
            fresh.emailVerified = true;
            fresh.workspace.user.emailVerified = true;
            fresh.workspace.user.emailEverVerified = true;
            fresh.verificationToken = null;
            fresh.workspace.user.verificationTokenExpiresAt = null;
          }
        }
        return { save: true, value: { replayed: false } };
      },
      { initialUser: user }
    );
    if (commit2fa?.value?.replayed) {
      reply.clearCookie(OAUTH_2FA_COOKIE, {
        path: '/api/v2/auth/oauth',
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsRequest(req)
      });
      reply.code(401);
      return {
        code: 'OAUTH_2FA_RESTART_REQUIRED',
        restartRequired: true,
        error: 'This two-factor authentication code was already used. Please restart social sign-in and enter a fresh code.'
      };
    }

    reply.clearCookie(OAUTH_2FA_COOKIE, {
      path: '/api/v2/auth/oauth',
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req)
    });

    await issueUserSession({ repo, req, reply, userId: user.userId });
    const primaryBlogId = user.workspace.brands.find((b) => !b.deleted)?.blogId ?? 0;
    const safeNext = sanitizePostAuthRedirectPath(meta2fa.next);
    return {
      ok: true,
      user: presentSafeUserProfile(user.workspace.user),
      primaryBlogId,
      nextPath: safeNext
    };
  });

  app.post('/api/v2/auth/verify-email', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:token:verify:${getClientIp(req)}`,
      maxHits: 10,
      windowSeconds: 900,
      message: 'Too many email verification attempts. Please try again in 15 minutes.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as { token?: unknown };
    const verifyToken = readStringField(body.token).trim();
    if (!verifyToken || isStoredTokenHash(verifyToken)) {
      reply.code(400);
      return { error: 'Verification token is required.' };
    }
    const user = await repo.getUserByVerificationToken(verifyToken);
    if (!user) {
      reply.code(400);
      return { error: 'Invalid or already used verification link.' };
    }
    const tokenExpiresAt = user.workspace.user.verificationTokenExpiresAt;
    if (tokenExpiresAt && Number.isFinite(Date.parse(tokenExpiresAt)) && Date.now() > Date.parse(tokenExpiresAt)) {
      reply.code(400);
      return { error: 'This verification link has expired. Sign in and request a new verification email from Settings.' };
    }
    const pendingRefUid =
      !user.workspace.affiliation?.referralCredited &&
      typeof user.workspace.affiliation?.pendingReferrerUserId === 'number' &&
      user.workspace.affiliation.pendingReferrerUserId !== user.userId
        ? user.workspace.affiliation.pendingReferrerUserId
        : null;
    user.emailVerified = true;
    user.workspace.user.emailVerified = true;
    user.workspace.user.emailEverVerified = true;
    user.workspace.user.verificationTokenExpiresAt = null;
    user.workspace.user.lastDeliveredVerificationToken = null;
    user.workspace.user.lastDeliveredVerificationExpiresAt = null;
    user.workspace.user.verificationTokenDeliveryPending = false;
    user.verificationToken = null;
    if (pendingRefUid && user.workspace.affiliation) {
      user.workspace.affiliation.referralCredited = true;
      user.workspace.affiliation.pendingReferrerUserId = null;
    }
    await repo.saveUser(user);
    if (pendingRefUid) {
      await runAtomicUserMutation(repo, pendingRefUid, (refFresh) => {
        refFresh.workspace.affiliation.signups += 1;
        return { save: true, value: true };
      });
    }
    return { ok: true, email: user.email };
  });

  app.post('/api/v2/auth/resend-verification', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo, { chunks: 'none' });
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return { code: 'HUMAN_SESSION_REQUIRED', error: 'Resending verification email requires a signed-in browser session.' };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:email:verify-resend:${auth.user.userId}`,
      maxHits: 3,
      windowSeconds: 900,
      message: 'Too many verification email requests. Please wait 15 minutes before requesting another.'
    });
    if (rl) return rl;
    if (auth.user.emailVerified) {
      return { ok: true, alreadyVerified: true, verificationEmailSent: false };
    }
    const freshToken = randomToken('vrf', 20);
    const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const updated = await runAtomicUserMutation(
      repo,
      auth.user.userId,
      (fresh) => {
        if (fresh.emailVerified) {
          return {
            save: false,
            value: {
              alreadyVerified: true as const,
              email: fresh.email
            }
          };
        }
        const profile = fresh.workspace.user;
        const attempt = (profile.verificationAttempt ?? 0) + 1;
        profile.verificationAttempt = attempt;
        // Keep a confirmed link active until its replacement has been delivered.
        if (!profile.lastDeliveredVerificationToken ||
            !(Date.parse(profile.lastDeliveredVerificationExpiresAt ?? '') > Date.now())) {
          fresh.verificationToken = freshToken;
          profile.verificationTokenExpiresAt = expiresAt;
          profile.verificationTokenDeliveryPending = true;
        }
        return {
          save: true,
          value: { alreadyVerified: false as const, email: fresh.email,
            generation: profile.verificationGeneration, attempt }
        };
      },
      { initialUser: auth.user, hydration: { chunks: 'none' } }
    );
    if (!updated || updated.value.alreadyVerified) {
      return { ok: true, alreadyVerified: true, verificationEmailSent: false, previousLinkPreserved: false };
    }
    const origin = getRequestOrigin(req);
    const verifyUrl = `${origin}/activate-user?token=${encodeURIComponent(freshToken)}`;
    const delivery = await sendTransactionalEmail(req.env, {
      to: updated.value.email,
      subject: 'Verify your Voution email address',
      text: `Confirm your Voution email address within 48 hours:\n${verifyUrl}`,
      html: renderBrandedEmailHtml({
        origin,
        heading: 'Verify your email address',
        bodyHtml: '<p style="margin:0;">Use the button below to confirm your Voution email address. This link expires in 48 hours.</p>',
        ctaLabel: 'Verify your email address',
        ctaUrl: verifyUrl,
        footerNote: 'You requested a fresh email verification link from your Voution workspace.'
      })
    });
    const active = await finishVerification(auth.user.userId, updated.value.email,
      updated.value.generation, updated.value.attempt, freshToken, expiresAt, delivery.delivered);
    return {
      ok: true, alreadyVerified: false, verificationEmailSent: delivery.delivered && active,
      previousLinkPreserved: !delivery.delivered && active
    };
  });

  app.post('/api/v2/auth/bootstrap-admin', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:bootstrap-admin:${getClientIp(req)}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many admin bootstrap attempts. Please wait 15 minutes.'
    });
    if (rl) return rl;

    const configuredToken = req.env?.ADMIN_BOOTSTRAP_TOKEN?.trim() || '';
    if (configuredToken.length < 24) {
      reply.code(503);
      return {
        error:
          'Admin bootstrap is disabled. Set ADMIN_BOOTSTRAP_TOKEN (minimum 24 characters) in Cloudflare secrets to promote the initial verified admin.'
      };
    }

    const body = (req.body ?? {}) as { email?: string; bootstrapToken?: string };
    const providedToken = (req.headers?.['x-bootstrap-token'] || body.bootstrapToken || '').trim();
    if (!providedToken || !timingSafeEqualStr(providedToken, configuredToken)) {
      reply.code(403);
      return { error: 'Invalid admin bootstrap token.' };
    }

    const existingUsers = await repo.listUsers();
    if (existingUsers.some((u) => u.role === 'ADMIN')) {
      reply.code(409);
      return {
        error: 'An administrator account is already provisioned. Use Operator Backoffice to manage roles.'
      };
    }

    const email = (body.email || '').trim().toLowerCase();
    if (!email) {
      reply.code(400);
      return { error: 'Target account email is required.' };
    }

    const target = await repo.getUserByEmail(email);
    if (!target) {
      reply.code(404);
      return { error: 'Target account not found. Register and verify the email first.' };
    }
    if (target.status !== 'ACTIVE') {
      reply.code(403);
      return { error: 'Target account is not active.' };
    }
    if (!target.emailVerified) {
      reply.code(400);
      return {
        error: 'Target account must verify its email address before being promoted to ADMIN.'
      };
    }

    applyAdminEntitlements(target);
    await repo.saveUser(target);
    return {
      ok: true,
      user: {
        userId: target.userId,
        email: target.email,
        name: target.name,
        role: target.role,
        plan: target.plan
      }
    };
  });

  app.post('/api/v2/auth/forgot-password', async (req, reply) => {
    const clientIp = getClientIp(req);
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:forgot:${clientIp}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many password reset requests. Please try again later.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      email?: unknown;
      cfTurnstileToken?: unknown;
      'cf-turnstile-response'?: unknown;
    };
    const email = readStringField(body.email).trim().toLowerCase();
    if (!email || !email.includes('@')) {
      reply.code(400);
      return { error: 'Please enter a valid email address.' };
    }

    const turnstileCheck = await verifyTurnstileToken({
      env: req.env,
      token: body['cf-turnstile-response'] ?? body.cfTurnstileToken,
      expectedAction: 'forgot_password',
      clientIp: getClientAddress(req)
    });
    if (!turnstileCheck.ok) {
      reply.code(turnstileCheck.status);
      return { error: turnstileCheck.error };
    }

    const user = await repo.getUserByEmail(email);
    if (!user) {
      await verifyDummyPassword('forgot-password-timing');
      // Avoid account enumeration
      return { ok: true, message: 'If an account matches that email, a reset link has been dispatched.' };
    }

    const rawToken = randomToken('rst', 24);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3600 * 1000).toISOString();

    await repo.createPasswordReset({
      tokenHash,
      userId: user.userId,
      expiresAt,
      used: false,
      createdAt: now.toISOString()
    });

    const origin = getRequestOrigin(req);
    const resetUrl = `${origin}/new-password?token=${encodeURIComponent(rawToken)}`;
    await sendTransactionalEmail(req.env, {
      to: user.email,
      subject: 'Reset your Voution password',
      text: `Reset your password within 60 minutes:\n${resetUrl}`,
      html: renderBrandedEmailHtml({
        origin,
        heading: 'Reset your password',
        bodyHtml: '<p style="margin:0;">A password reset was requested for your Voution account. Use the button below to choose a new password within the next 60 minutes.</p>',
        ctaLabel: 'Set a new password',
        ctaUrl: resetUrl,
        footerNote: 'If you did not request this reset, you can safely ignore this email.'
      })
    });

    return {
      ok: true,
      message: 'If an account matches that email, a reset link has been dispatched.'
    };
  });

  app.post('/api/v2/auth/reset-password', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:token:reset:${getClientIp(req)}`,
      maxHits: 10,
      windowSeconds: 900,
      message: 'Too many password reset attempts. Please try again in 15 minutes.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as { token?: unknown; newPassword?: unknown };
    const resetToken = readStringField(body.token).trim();
    const nextPassword = readStringField(body.newPassword);
    if (!resetToken) {
      reply.code(400);
      return { error: 'Valid reset token and a new password are required.' };
    }
    const resetPwdCheck = validatePasswordPolicy(nextPassword);
    if (!resetPwdCheck.ok) {
      reply.code(400);
      return { error: resetPwdCheck.error };
    }

    const tokenHash = await sha256Hex(resetToken);
    const resetRow = await repo.getPasswordReset(tokenHash);
    if (!resetRow || resetRow.used || resetRow.expiresAt <= new Date().toISOString()) {
      reply.code(400);
      return { error: 'This password reset link is invalid or has expired.' };
    }

    const user = await repo.getUserById(resetRow.userId);
    if (!user) {
      reply.code(404);
      return { error: 'Account not found.' };
    }

    const { hashHex, saltHex } = await hashPassword(nextPassword);
    const nowIso = new Date().toISOString();
    // SEC-11: Password reset must evict any attacker holding a static API token, OAuth grant, or
    // attacker-enrolled TOTP secret in addition to deleting active browser sessions.
    // Atomically consume the password_resets token inside the same conditional commit so concurrent
    // submissions of the same reset token can never both succeed or overwrite credentials.
    try {
      const resetCommitted = await runAtomicUserMutation(
        repo,
        user.userId,
        (fresh) => {
          fresh.passwordHash = hashHex;
          fresh.passwordSalt = saltHex;
          fresh.apiToken = `${REVOKED_API_TOKEN_PREFIX}${fresh.userId}:${randomToken('', 12)}`;
          fresh.workspace.user.apiToken = '';
          fresh.workspace.user.apiTokenPrefix = null;
          fresh.workspace.user.apiTokenCreatedAt = null;
          fresh.workspace.user.apiTokenLastUsedAt = null;
          fresh.workspace.user.apiTokenExpiresAt = null;
          fresh.totpEnabled = false;
          fresh.totpSecret = null;
          fresh.workspace.user.totpEnabled = false;
          fresh.workspace.user.lastTotpStep = null;
          for (const grant of fresh.workspace.mcpOAuthGrants ?? []) {
            if (!grant.revokedAt) {
              grant.revokedAt = nowIso;
              grant.revokeReason = 'Revoked automatically on password reset.';
            }
          }
          return { save: true, value: true };
        },
        {
          initialUser: user,
          saveOptions: {
            consumePasswordResetTokenHash: tokenHash,
            deleteAllPasswordResetsForUser: true
          }
        }
      );
      if (!resetCommitted) {
        reply.code(404);
        return { error: 'Account not found.' };
      }
    } catch (err) {
      if (err instanceof SavePreconditionError && err.code === 'RESET_TOKEN_CONSUMED') {
        reply.code(400);
        return { error: 'This password reset link is invalid or has expired.' };
      }
      throw err;
    }
    await repo.deleteUserSessions(user.userId);

    return { ok: true };
  });

  app.post('/api/v2/auth/accept-invite', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:token:invite:${getClientIp(req)}`,
      maxHits: 10,
      windowSeconds: 900,
      message: 'Too many invitation acceptance attempts. Please try again in 15 minutes.'
    });
    if (rl) return rl;

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      token?: unknown;
      password?: unknown;
      totpCode?: unknown;
      cfTurnstileToken?: unknown;
      'cf-turnstile-response'?: unknown;
    };
    const inviteToken = readStringField(body.token).trim();
    const invitePassword = readStringField(body.password);
    const inviteTotpCode = readStringField(body.totpCode).trim();
    if (!inviteToken || isStoredTokenHash(inviteToken) || !invitePassword) {
      reply.code(400);
      return { error: 'Invitation token and password are required.' };
    }

    const turnstileCheck = await verifyTurnstileToken({
      env: req.env,
      token: body['cf-turnstile-response'] ?? body.cfTurnstileToken,
      expectedAction: 'accept_invite',
      clientIp: getClientAddress(req)
    });
    if (!turnstileCheck.ok) {
      reply.code(turnstileCheck.status);
      return { error: turnstileCheck.error };
    }

    const inv = await repo.getInvitation(inviteToken);
    if (!inv || inv.status === 'ACCEPTED' || inv.status === 'REVOKED') {
      reply.code(400);
      return { error: 'Invitation token is invalid, revoked, or has already been accepted.' };
    }

    const ownerPreview = await repo.getUserById(inv.ownerUserId);
    const rosterExists = Boolean(
      ownerPreview?.workspace.teamMembers.some((m) =>
        inv.memberId ? m.id === inv.memberId : m.email.toLowerCase() === inv.email.toLowerCase()
      )
    );
    if (!ownerPreview || !rosterExists) {
      await repo.revokeInvitation(inv.token);
      reply.code(400);
      return { error: 'This invitation has been revoked by the workspace owner.' };
    }

    let collaborator = await repo.getUserByEmail(inv.email);
    let acceptedInviteTotpStep: number | null = null;
    if (collaborator) {
      const inviteAcctHash = await sha256Hex(inv.email.trim().toLowerCase());
      const acctRl = await enforceRateLimit({
        repo,
        reply,
        bucketKey: `rl:login:acct:${inviteAcctHash}`,
        maxHits: 15,
        windowSeconds: 900,
        message: 'Too many authentication attempts for this account. Please wait 15 minutes before trying again.'
      });
      if (acctRl) return acctRl;
      const validExistingPwd = await verifyPassword(
        invitePassword,
        collaborator.passwordHash,
        collaborator.passwordSalt
      );
      if (!validExistingPwd) {
        reply.code(401);
        return {
          error:
            'An account already exists for this email. Enter your existing account password to accept this invitation.'
        };
      }
      if (collaborator.status !== 'ACTIVE') {
        reply.code(403);
        return { error: 'This existing account is currently suspended.' };
      }
      if (collaborator.totpEnabled && collaborator.totpSecret) {
        if (!inviteTotpCode) {
          return {
            ok: false,
            requiresTwoFactor: true,
            message: 'Two-factor authentication code required for your existing account.'
          };
        }
        const totpCheck = await verifyTotpCodeWithStep(
          collaborator.totpSecret,
          inviteTotpCode,
          1,
          Date.now(),
          typeof collaborator.workspace.user.lastTotpStep === 'number'
            ? collaborator.workspace.user.lastTotpStep
            : null
        );
        if (!totpCheck.ok) {
          reply.code(401);
          return { error: 'Invalid 6-digit TOTP verification code.' };
        }
        acceptedInviteTotpStep = totpCheck.step;
      }
    } else {
      const newPwdCheck = validatePasswordPolicy(invitePassword);
      if (!newPwdCheck.ok) {
        reply.code(400);
        return { error: newPwdCheck.error };
      }
    }

    // Mutually exclusive atomic claim against concurrent acceptance, expiry, and revocation
    const claimState = await repo.claimInvitationAcceptance(inv.token);
    if (claimState !== 'claimed') {
      if (claimState === 'in_progress') {
        reply.code(409);
        return { error: 'Invitation acceptance is already in progress. Please retry shortly.' };
      }
      reply.code(400);
      return {
        error:
          claimState === 'expired'
            ? 'This invitation link has expired. Ask the workspace owner for a new invitation.'
            : 'Invitation token is invalid, revoked, or has already been accepted.'
      };
    }

    let grantedBlogIds: number[] = [];
    let verificationEmailSent = false;
    try {
      let freshVerificationToken: string | null = null;
      if (!collaborator) {
        const { userId, blogId } = await repo.allocateIds();
        const { hashHex, saltHex } = await hashPassword(invitePassword);
        const apiToken = `${UNISSUED_API_TOKEN_PREFIX}${userId}:${randomToken('', 12)}`;
        freshVerificationToken = randomToken('vrf', 18);
        const workspace = createCleanUserWorkspace({
          userId,
          blogId,
          email: inv.email,
          name: inv.name,
          apiToken: '',
          plan: NEW_USER_TRIAL_PLAN,
          startTrial: true,
          isAdmin: false,
          emailVerified: false,
          origin: getRequestOrigin(req)
        });
        workspace.user.emailEverVerified = false;
        workspace.user.verificationTokenExpiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
        const nowIso = new Date().toISOString();
        collaborator = {
          userId,
          email: inv.email.toLowerCase(),
          name: inv.name,
          passwordHash: hashHex,
          passwordSalt: saltHex,
          apiToken,
          totpSecret: null,
          totpEnabled: false,
          plan: NEW_USER_TRIAL_PLAN,
          status: 'ACTIVE',
          emailVerified: false,
          verificationToken: freshVerificationToken,
          role: 'USER',
          workspace,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await repo.saveUser(collaborator);
      }

      // On invitation retry for an existing unverified account, persist the fresh raw verification
      // token BEFORE activating the owner's roster entry or committing the invitation grant, so any
      // transient save failure releases the ACCEPTING claim without leaving an ACTIVE roster row.
      // Bind to the invitation email so a concurrent email change cannot leak a token across emails.
      let tokenToVerify = freshVerificationToken;
      let verifyRecipientEmail = collaborator.email;
      const invitedEmailLower = inv.email.trim().toLowerCase();
      if (!tokenToVerify && !collaborator.emailVerified) {
        const retryRawToken = randomToken('ver', 24);
        const persistedVerify = await runAtomicUserMutation(
          repo,
          collaborator.userId,
          (fresh) => {
            if (fresh.emailVerified) return { save: false, value: null as string | null };
            if (fresh.email.trim().toLowerCase() !== invitedEmailLower) {
              return { save: false, value: null as string | null };
            }
            fresh.verificationToken = retryRawToken;
            fresh.workspace.user.verificationTokenExpiresAt = new Date(
              Date.now() + 48 * 3600 * 1000
            ).toISOString();
            return { save: true, value: fresh.email };
          },
          { hydration: { chunks: 'none' } }
        );
        if (persistedVerify?.value) {
          tokenToVerify = retryRawToken;
          verifyRecipientEmail = persistedVerify.value;
        }
      }

      if (collaborator && acceptedInviteTotpStep !== null) {
        const stepToSave = acceptedInviteTotpStep;
        const totpReserved = await runAtomicUserMutation(
          repo,
          collaborator.userId,
          (fresh) => {
            const prevStep =
              typeof fresh.workspace.user.lastTotpStep === 'number'
                ? fresh.workspace.user.lastTotpStep
                : null;
            if (prevStep !== null && stepToSave <= prevStep) {
              return { save: false, value: false };
            }
            fresh.workspace.user.lastTotpStep = stepToSave;
            return { save: true, value: true };
          },
          { hydration: { chunks: 'none' } }
        );
        if (!totpReserved?.value) {
          await repo.releaseInvitationClaim(inv.token);
          reply.code(401);
          return {
            error: 'This two-factor authentication code was already used. Wait for the next code and try again.'
          };
        }
      }

      const collabUserId = collaborator.userId;
      const ownerMutation = await runAtomicUserMutation(repo, inv.ownerUserId, (owner) => {
        const member = owner.workspace.teamMembers.find((m) =>
          inv.memberId ? m.id === inv.memberId : m.email.toLowerCase() === inv.email.toLowerCase()
        );
        if (!member) {
          return { save: false, value: { revoked: true, validAssigned: [] as number[] } };
        }
        member.status = 'ACTIVE';
        member.collaboratorUserId = collabUserId;
        const activeOwnerBrandIds = new Set(
          owner.workspace.brands.filter((b) => !b.deleted).map((b) => b.blogId)
        );
        const validAssigned = inv.assignedBrands.filter((bid) => activeOwnerBrandIds.has(bid));
        return { save: true, value: { revoked: false, validAssigned } };
      });

      if (!ownerMutation || ownerMutation.value.revoked) {
        await repo.revokeInvitation(inv.token);
        reply.code(400);
        return { error: 'This invitation has been revoked by the workspace owner.' };
      }

      grantedBlogIds = ownerMutation.value.validAssigned;
      const nowGrantIso = new Date().toISOString();
      const grantRows =
        grantedBlogIds.length > 0 && collaborator.userId !== inv.ownerUserId
          ? grantedBlogIds.map((blogId) => ({
              userId: collaborator!.userId,
              ownerUserId: inv.ownerUserId,
              blogId,
              role: inv.role,
              createdAt: nowGrantIso
            }))
          : [];

      // Atomically grant brand memberships ONLY if invitation is still actively ACCEPTING (not concurrently revoked)
      const acceptedAtomically = await repo.grantBrandMembershipsAndMarkAccepted(inv.token, grantRows);
      if (!acceptedAtomically) {
        await runAtomicUserMutation(repo, inv.ownerUserId, (owner) => {
          owner.workspace.teamMembers = owner.workspace.teamMembers.filter((m) =>
            inv.memberId ? m.id !== inv.memberId : m.email.toLowerCase() !== inv.email.toLowerCase()
          );
          return { save: true, value: true };
        });
        reply.code(400);
        return { error: 'This invitation has been revoked by the workspace owner.' };
      }

      if (tokenToVerify) {
        const origin = getRequestOrigin(req);
        const verifyUrl = `${origin}/activate-user?token=${encodeURIComponent(tokenToVerify)}`;
        const mailRes = await sendTransactionalEmail(req.env, {
          to: verifyRecipientEmail,
          subject: 'Verify your Voution email address',
          text: `Welcome to Voution, ${collaborator.name}.\nConfirm control of your email address by opening:\n${verifyUrl}`,
          html: renderBrandedEmailHtml({
            origin,
            heading: 'Verify your email address',
            bodyHtml: `<p style="margin:0;">Welcome to Voution, <strong>${escapeHtml(collaborator.name)}</strong>. Confirm control of your email address to complete your collaborator setup.</p>`,
            ctaLabel: 'Verify your email address',
            ctaUrl: verifyUrl
          })
        });
        verificationEmailSent = mailRes.delivered;
      }
    } catch (err) {
      await repo.releaseInvitationClaim(inv.token);
      throw err;
    }

    await issueUserSession({ repo, req, reply, userId: collaborator.userId });
    const ownPrimaryBlogId = collaborator.workspace.brands.find((b) => !b.deleted)?.blogId ?? 0;
    const primaryBlogId = grantedBlogIds[0] ?? ownPrimaryBlogId;
    return {
      ok: true,
      primaryBlogId,
      assignedBrands: grantedBlogIds,
      emailVerified: collaborator.emailVerified,
      verificationEmailSent
    };
  });

  app.patch('/api/v2/settings/users/profile', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      name?: unknown;
      email?: unknown;
      currentPassword?: unknown;
      newPassword?: unknown;
      notificationPrefs?: { weeklyDigest?: boolean; publishFailure?: boolean };
    };
    if (body.name !== undefined) {
      const checkedName = sanitizeDisplayName(body.name, {
        minLen: 2,
        maxLen: 80,
        label: 'Full name'
      });
      if (!checkedName.ok) {
        reply.code(400);
        return { error: checkedName.error };
      }
      user.name = checkedName.value;
      user.workspace.user.name = user.name;
    }

    let emailChanged = false;
    let previousEmail: string | null = null;
    let freshVerificationToken: string | null = null;
    const rawEmail = readStringField(body.email);
    const currentPassword = readStringField(body.currentPassword);
    const newPassword = readStringField(body.newPassword);
    if (rawEmail && rawEmail.includes('@')) {
      if (/[\x00-\x1f\x7f]/.test(rawEmail)) {
        reply.code(400);
        return { error: 'Please provide a valid email address.' };
      }
      const nextEmail = rawEmail.trim().toLowerCase();
      if (nextEmail !== user.email) {
        if (!currentPassword) {
          reply.code(400);
          return { error: 'Current password is required to change your email address.' };
        }
        const validCurrentPwd = await verifyPassword(
          currentPassword,
          user.passwordHash,
          user.passwordSalt
        );
        if (!validCurrentPwd) {
          reply.code(401);
          return { code: 'STEP_UP_AUTH_REQUIRED', error: 'Current password is incorrect.' };
        }
        const conflict = await repo.getUserByEmail(nextEmail);
        if (conflict && conflict.userId !== user.userId) {
          reply.code(409);
          return { error: 'That email address is already registered to another account.' };
        }
        if (user.emailVerified) {
          user.workspace.user.emailEverVerified = true;
        }
        previousEmail = user.email;
        freshVerificationToken = randomToken('vfy', 20);
        user.email = nextEmail;
        user.workspace.user.email = nextEmail;
        user.emailVerified = false;
        user.workspace.user.emailVerified = false;
        user.workspace.user.verificationTokenExpiresAt = new Date(
          Date.now() + 48 * 3600 * 1000
        ).toISOString();
        user.workspace.user.lastDeliveredVerificationToken = null;
        user.workspace.user.lastDeliveredVerificationExpiresAt = null;
        user.workspace.user.verificationGeneration = randomToken('gen', 16);
        user.workspace.user.verificationAttempt = 1;
        user.workspace.user.verificationDeliveredAttempt = 0;
        user.workspace.user.verificationTokenDeliveryPending = true;
        user.verificationToken = freshVerificationToken;
        emailChanged = true;
      }
    }
    if (body.notificationPrefs && typeof body.notificationPrefs === 'object') {
      user.workspace.user.notificationPrefs = {
        weeklyDigest:
          typeof body.notificationPrefs.weeklyDigest === 'boolean'
            ? body.notificationPrefs.weeklyDigest
            : user.workspace.user.notificationPrefs?.weeklyDigest ?? true,
        publishFailure:
          typeof body.notificationPrefs.publishFailure === 'boolean'
            ? body.notificationPrefs.publishFailure
            : user.workspace.user.notificationPrefs?.publishFailure ?? true
      };
    }

    let passwordRotated = false;
    if (newPassword) {
      if (!currentPassword) {
        reply.code(400);
        return { error: 'Current password is required to set a new password.' };
      }
      const valid = await verifyPassword(currentPassword, user.passwordHash, user.passwordSalt);
      if (!valid) {
        reply.code(401);
        return { code: 'STEP_UP_AUTH_REQUIRED', error: 'Current password is incorrect.' };
      }
      const nextPwdCheck = validatePasswordPolicy(newPassword);
      if (!nextPwdCheck.ok) {
        reply.code(400);
        return { error: nextPwdCheck.error };
      }
      const { hashHex, saltHex } = await hashPassword(newPassword);
      user.passwordHash = hashHex;
      user.passwordSalt = saltHex;
      passwordRotated = true;
    }

    await repo.saveUser(user, passwordRotated ? { deleteAllPasswordResetsForUser: true } : undefined);
    if (emailChanged && freshVerificationToken) {
      const origin = getRequestOrigin(req);
      const verifyUrl = `${origin}/activate-user?token=${encodeURIComponent(freshVerificationToken)}`;
      const delivery = await sendTransactionalEmail(req.env, {
        to: user.email,
        subject: 'Verify your new Voution email address',
        text: `Your Voution account email was updated. Confirm this new address within 48 hours:\n${verifyUrl}`,
        html: `<p>Your Voution account email was updated.</p><p><a href="${escapeHtml(verifyUrl)}">Verify your new email address</a> (expires in 48 hours).</p>`
      });
      if (delivery.delivered) {
        await finishVerification(user.userId, user.email, user.workspace.user.verificationGeneration, 1,
          freshVerificationToken, user.workspace.user.verificationTokenExpiresAt!, true);
      }
      if (previousEmail && previousEmail !== user.email) {
        await sendTransactionalEmail(req.env, {
          to: previousEmail,
          subject: 'Security alert: your Voution email address was changed',
          text: `Your Voution account email was changed from ${previousEmail} to ${user.email}. If you did not make this change, reset your password or contact support immediately.`,
          html: `<p>Your Voution account email was changed from <strong>${escapeHtml(previousEmail)}</strong> to <strong>${escapeHtml(user.email)}</strong>. If you did not authorize this change, contact support immediately.</p>`
        });
      }
    }
    if (passwordRotated) {
      await repo.deleteUserSessions(user.userId);
      await issueUserSession({ repo, req, reply, userId: user.userId });
    }
    const safeUser = presentSafeUserProfile(user.workspace.user);
    return { data: safeUser, emailVerificationRequired: emailChanged };
  });

  app.get('/api/v2/settings/users/location-from-ip', async (req) => {
    const country = resolveCountryName(req.countryCode || req.headers?.['cf-ipcountry'] || 'ID');
    return { data: { countryCode: country.code, countryName: country.name } };
  });

  app.get('/api/v2/features/check-all', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    return {
      data: resolveEffectiveFeatures(
        meta.featureFlags,
        user.workspace.user.features,
        user.role
      )
    };
  });

  app.get('/api/v2/authorization/authorities', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.user.authorities };
  });

  app.get('/api/v2/notifications', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.notifications };
  });

  app.post('/api/v2/notifications/:id/read', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const n = fresh.workspace.notifications.find((item) => item.id === id);
        if (!n || n.read) return { save: false, value: false };
        n.read = true;
        return { save: true, value: true };
      },
      { initialUser: user }
    );
    return { ok: true };
  });

  // ==========================================
  // Brands & Connections (Multi-Tenant + Plan Quotas)
  // ==========================================
  app.get('/api/v2/brands', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: await listAccessibleBrands(repo, user) };
  });

  app.post('/api/v2/brands', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };

    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as { name?: unknown; timezone?: unknown; currency?: unknown };
    const checkedName = sanitizeDisplayName(body.name, {
      minLen: 1,
      maxLen: 80,
      label: 'Brand name'
    });
    if (!checkedName.ok) {
      reply.code(400);
      return { error: checkedName.error };
    }
    const name = checkedName.value;
    const timezone = readStringField(body.timezone).trim() || 'Asia/Jakarta';
    const currency = readStringField(body.currency).trim() || 'IDR';

    const quota = PLAN_QUOTAS[user.plan];
    const activeCount = user.workspace.brands.filter((b) => !b.deleted).length;
    if (user.role !== 'ADMIN' && activeCount >= quota.brandLimit) {
      reply.code(403);
      return {
        error: `Your ${quota.label} plan includes up to ${quota.brandLimit} brand(s). Upgrade your subscription in User Settings to add more brands.`
      };
    }

    const blogId = await repo.allocateBlogId();
    const created = createBrandRecord({
      blogId,
      userId: user.userId,
      name,
      timezone,
      currency
    });
    user.workspace.brands.push(created);
    await repo.saveUser(user);
    return { data: created };
  });

  app.patch('/api/v2/brands/:blogId', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as { name?: unknown; timezone?: unknown; currency?: unknown; websiteDomain?: unknown };

    let nextBrandName: string | null = null;
    if (body.name !== undefined) {
      const checkedName = sanitizeDisplayName(body.name, {
        minLen: 1,
        maxLen: 80,
        label: 'Brand name'
      });
      if (!checkedName.ok) {
        reply.code(400);
        return { error: checkedName.error };
      }
      nextBrandName = checkedName.value;
    }

    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const brand = fresh.workspace.brands.find(
          (b) => b.blogId === access.brand.blogId && !b.deleted
        );
        if (!brand) return { save: false, value: null };
        if (nextBrandName !== null) brand.name = nextBrandName;
        if (typeof body.timezone === 'string' && body.timezone.trim()) brand.timezone = body.timezone.trim();
        if (typeof body.currency === 'string' && body.currency.trim()) brand.currency = body.currency.trim();
        if (typeof body.websiteDomain === 'string') brand.websiteDomain = body.websiteDomain.trim();
        return { save: true, value: brand };
      },
      { initialUser: access.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: updated.value };
  });

  app.put('/api/v2/brands/:blogId/goals', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const parsed = validateMonthlyGoalsInput(((req.body ?? {}) as Record<string, unknown>));
    if (!parsed.ok) {
      reply.code(400);
      return { error: parsed.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!target) return { save: false, value: null };
        target.monthlyGoals = parsed.goals;
        return { save: true, value: target.monthlyGoals };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: updated.value };
  });

  app.put('/api/v2/brands/:blogId/pillars', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const parsed = validateContentPillarsInput((req.body ?? {}) as Record<string, unknown>);
    if (!parsed.ok) {
      reply.code(400);
      return { error: parsed.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!target) return { save: false, value: null };
        if (parsed.rules === null) {
          delete target.contentPillars;
        } else {
          target.contentPillars = parsed.rules;
        }
        return { save: true, value: resolveBrandPillars(target) };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: updated.value };
  });

  app.put('/api/v2/brands/:blogId/pillars/override', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const parsed = validatePillarOverrideInput((req.body ?? {}) as Record<string, unknown>, access.brand);
    if (!parsed.ok) {
      reply.code(400);
      return { error: parsed.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!target) return { save: false, value: null };
        target.postPillarOverrides = applyPillarOverride(target.postPillarOverrides, parsed.postId, parsed.pillarId);
        return { save: true, value: { postId: parsed.postId, pillarId: parsed.pillarId } };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: updated.value };
  });

  app.get('/api/v2/brands/:blogId/alerts/config', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: resolveBrandAlertConfig(access.brand) };
  });

  app.put('/api/v2/brands/:blogId/alerts/config', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const parsed = await validateBrandAlertConfigInputAsync(
      (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    );
    if (!parsed.ok) {
      reply.code(400);
      return { error: parsed.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!target) return { save: false, value: { status: 404 as const } };
        if (auth.authMethod !== 'session') {
          const currentConfig = resolveBrandAlertConfig(target);
          const currentWebhook = (currentConfig.webhookUrl || '').trim();
          const nextWebhook = (parsed.config.webhookUrl || '').trim();
          const changesWebhook = Boolean(nextWebhook && nextWebhook !== currentWebhook);
          const enablesEmail = Boolean(parsed.config.emailEnabled && !currentConfig.emailEnabled);
          if (changesWebhook || enablesEmail) {
            return { save: false, value: { status: 403 as const } };
          }
        }
        target.alertConfig = parsed.config;
        return { save: true, value: { status: 200 as const, config: target.alertConfig } };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    if (updated?.value?.status === 403) {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error:
          'Configuring external alert destinations (webhookUrl or email delivery) requires a signed-in human browser session; API tokens may only adjust alert thresholds.'
      };
    }
    if (!updated?.value || updated.value.status !== 200) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: updated.value.config };
  });

  app.post('/api/v2/brands/:blogId/alerts/test', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `brand_alerts_test:u:${user.userId}:b:${access.brand.blogId}`,
      maxHits: 5,
      windowSeconds: 60,
      message: 'Too many test alert requests. Please wait a minute and try again.'
    });
    if (rl) return rl;

    const config = resolveBrandAlertConfig(access.brand);
    const nowIso = new Date().toISOString();
    const testAlert: GeneratedAlert = {
      dedupeKey: `test:${Date.now()}`,
      category: 'test',
      title: `Test alert for ${access.brand.name}`,
      body: 'Proactive alerts are active. Viral breakouts, reach drops, sync issues, and posting gaps will appear here.'
    };
    await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!target) return { save: false, value: 0 };
        recordAlertsInWorkspace(fresh.workspace, target, [testAlert], nowIso);
        return { save: true, value: 1 };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    const delivery = await dispatchExternalAlerts({
      env: req.env,
      ownerEmail: access.owner.email,
      brand: access.brand,
      config,
      alerts: [testAlert]
    });
    return { data: { inApp: true, ...delivery } };
  });

  app.post('/api/v2/brands/:blogId/sync', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `brand_sync:u:${user.userId}:b:${access.brand.blogId}`,
      maxHits: 6,
      windowSeconds: 60,
      message: 'Sync rate limit exceeded. Please wait before syncing again.'
    });
    if (rl) return rl;

    const q = (req.query ?? {}) as { network?: string; rebackfill?: string };
    const body = (req.body ?? {}) as { network?: string; rebackfill?: boolean };
    const rawNet = (q.network || body.network || '').trim();
    const onlyNetwork = isNetworkKey(rawNet) ? rawNet : undefined;
    if (rawNet && !onlyNetwork) {
      reply.code(400);
      return { error: 'Unsupported network.' };
    }
    const rebackfill =
      q.rebackfill === '1' ||
      q.rebackfill === 'true' ||
      body.rebackfill === true;

    // Run all provider HTTP calls against an isolated workspace copy, then commit ONLY synced
    // channel fields atomically so concurrent Planner/Inbox/Settings edits are never overwritten.
    const scratch = structuredClone(access.owner.workspace);
    const scratchBrand = scratch.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
    if (!scratchBrand) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }

    const result = await syncBrandChannelMetrics({
      repo,
      env: req.env,
      workspace: scratch,
      brand: scratchBrand,
      onlyNetwork,
      rebackfill
    });
    const touchedNetworks = Array.from(
      new Set([...result.syncedNetworks, ...result.skippedNetworks])
    ).filter((n): n is NetworkKey => isNetworkKey(n) && Object.hasOwn(scratchBrand.connections, n));

    if (touchedNetworks.length > 0) {
      const syncedAt = new Date().toISOString();
      const [postInventory, oauthCredentials] = await Promise.all([
        recentPostWindow(repo, access.brand).catch(() => []),
        repo.listOAuthCredentialsByBlog(access.brand.blogId).catch(() => [])
      ]);
      const commitRes = await runAtomicUserMutation(
        repo,
        access.owner.userId,
        (fresh) => {
          mergeSyncedBrandState(fresh.workspace, scratch, access.brand.blogId, touchedNetworks, access.owner.workspace.adCampaigns);
          const freshBrand = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
          let emitted: GeneratedAlert[] = [];
          if (freshBrand) {
            emitted = evaluateBrandAlerts({
              workspace: fresh.workspace,
              brand: freshBrand,
              postInventory,
              oauthCredentials
            });
            recordAlertsInWorkspace(fresh.workspace, freshBrand, emitted, syncedAt);
          }
          return { save: true, value: { emitted, config: resolveBrandAlertConfig(freshBrand) } };
        },
        { initialUser: access.owner, hydration: { chunks: 'none' } }
      );
      await Promise.all(
        result.syncedNetworks
          .filter((n): n is NetworkKey => n !== 'web' && isNetworkKey(n) && Object.hasOwn(scratchBrand.connections, n))
          .map((net) => repo.touchOAuthCredentialSync(access.brand.blogId, net, syncedAt).catch(() => undefined))
      );
      if (commitRes?.value?.emitted.length) {
        await dispatchExternalAlerts({
          env: req.env,
          ownerEmail: access.owner.email,
          brand: scratchBrand,
          config: commitRes.value.config,
          alerts: commitRes.value.emitted
        }).catch(() => undefined);
      }
    }
    return { data: result };
  });

  app.post('/api/v2/brands/:blogId/web/verify', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const brand = access.brand;
    const body = (req.body ?? {}) as { url?: string };
    const rawUrl = (body.url || brand.websiteDomain || '').trim();
    if (!rawUrl) {
      reply.code(400);
      return { error: 'Enter your real website URL (for example: https://yoursite.com).' };
    }
    const trackingKey = brand.trackingKey || randomToken('bm_trk', 12);
    brand.trackingKey = trackingKey;

    const limited = await enforceRateLimit({
      repo, reply, bucketKey: 'rl:web-verify:' + user.userId, maxHits: 10, windowSeconds: 60,
      message: 'Too many website checks. Try again in a minute.'
    });
    if (limited) return limited;
    const result = await verifyLiveWebsiteTracker({ rawUrl, trackingKey });
    if (result.error && !result.domain) {
      reply.code(400);
      return { error: result.error, data: result };
    }

    if (result.reachable && result.domain && result.trackerDetected && result.keyMatched) {
      const nowIso = new Date().toISOString();
      await runAtomicUserMutation(
        repo,
        access.owner.userId,
        (fresh) => {
          const targetBrand = fresh.workspace.brands.find(
            (b) => b.blogId === brand.blogId && !b.deleted
          );
          if (!targetBrand) return { save: false, value: false };
          targetBrand.trackingKey = trackingKey;
          targetBrand.websiteDomain = result.domain!;
          targetBrand.connections.web.connected = true;
          targetBrand.connections.web.verified = true;
          targetBrand.connections.web.authMode = 'tracker';
          targetBrand.connections.web.accountId = trackingKey;
          targetBrand.connections.web.accountHandle = result.domain!;
          targetBrand.connections.web.lastSync = nowIso;
          recordInitialMetricSnapshot(fresh.workspace, targetBrand, 'web', 0);
          return { save: true, value: true };
        },
        { initialUser: access.owner }
      );
    }

    return { data: result };
  });

  // Website tracker self-test. The test is recorded as a `verification` event and as a timestamp on
  // the connection; it is not a visitor page load and is never aggregated into analytics (#130).
  app.post('/api/v2/settings/brands/connections/web/test', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { blogId?: number | string };
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    // Exercise the same path a real beacon takes: tracking key -> brand -> event store.
    const indexed = access.brand.trackingKey ? await repo.getBrandByTrackingKey(access.brand.trackingKey) : null;
    if (!indexed || indexed.blogId !== blogId) {
      reply.code(409);
      return { error: 'This brand\'s tracking key is not registered with the collector yet. Save the brand and retry.' };
    }
    const recorded = await recordBrandWebEvent({
      repo,
      blogId,
      visitorId: 'verification',
      sessionId: 'verification',
      eventType: 'verification',
      eventName: 'verification_ping',
      path: '/verification-test',
      countryCode: req.countryCode || req.headers?.['cf-ipcountry'] || null
    });
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (owner) => {
        const conn = owner.workspace.brands.find((b) => b.blogId === blogId && !b.deleted)?.connections.web;
        if (!conn) return { save: false, value: null };
        conn.lastTestAt = recorded.createdAt;
        return { save: true, value: recorded.createdAt };
      },
      { initialUser: access.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    return { data: { ok: true, eventId: recorded.id, lastTestAt: updated.value } };
  });

  app.get('/api/v2/settings/brands/connections', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const brand = access.brand;
    const brandConnections = ensureBrandConnectionMap(brand);
    const [hasLiveWebEvents, storedCredentials] = await Promise.all([
      !brandConnections.web?.connected ? repo.hasBrandWebEvents(brand.blogId) : Promise.resolve(false),
      repo.listOAuthCredentialsByBlog(brand.blogId)
    ]);
    const credByNetwork = new Map(storedCredentials.map((c) => [c.network, c]));
    const canSeeTrackingKey = access.role !== 'CLIENT_REVIEWER';
    const enriched = Object.values(brandConnections).map((conn) => {
      if (conn.network === 'web' && (conn.connected || hasLiveWebEvents)) {
        return {
          ...conn,
          connected: true,
          verified: true,
          authMode: 'tracker' as const,
          accountId: canSeeTrackingKey ? conn.accountId || brand.trackingKey || `web-${brand.blogId}` : `web-${brand.blogId}`,
          accountHandle: conn.accountHandle || brand.websiteDomain || 'Live tracker connected'
        };
      }
      if (!conn.connected) {
        return { ...conn, verified: false, authMode: undefined };
      }
      const cred = credByNetwork.get(conn.network);
      const hasCred = Boolean(cred?.accessToken);
      return {
        ...conn,
        verified: hasCred,
        authMode: hasCred
          ? conn.authMode && conn.authMode !== 'unverified'
            ? conn.authMode
            : ('token' as const)
          : ('unverified' as const)
      };
    });
    return {
      data: enriched,
      ...(canSeeTrackingKey ? { trackingKey: brand.trackingKey } : {}),
      websiteDomain: brand.websiteDomain || ''
    };
  });

  app.get('/api/v2/settings/brands/connections/:network/last-connection', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { network } = req.params as { network: string };
    if (!isNetworkKey(network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const conn = ensureBrandConnectionMap(access.brand)[network];
    if (!conn || !conn.connected) return { data: {} };
    const canSeeTrackingKey = access.role !== 'CLIENT_REVIEWER';
    return {
      data: {
        connected: true,
        verified: Boolean(conn.verified),
        lastSync: conn.lastSync,
        accountId: network === 'web' && !canSeeTrackingKey ? `web-${access.brand.blogId}` : conn.accountId,
        accountHandle: conn.accountHandle
      }
    };
  });

  app.post('/api/v2/settings/brands/connections/:network/toggle', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };

    const { network } = req.params as { network: string };
    if (!isNetworkKey(network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const q = (req.query ?? {}) as { blogId?: string };
    const body = (req.body ?? {}) as {
      blogId?: number;
      handle?: string;
      accessToken?: string;
      accountId?: string;
      connect?: boolean;
    };
    const access = await resolveBrandAccess(repo, user, body.blogId ?? q.blogId, {
      requireAdmin: true
    });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const brand = access.brand;
    const connections = ensureBrandConnectionMap(brand);
    if (!connections[network]) {
      reply.code(404);
      return { error: 'Brand or network not found.' };
    }

    const target = connections[network];
    const shouldConnect = typeof body.connect === 'boolean' ? body.connect : !target.connected;
    const nowIso = new Date().toISOString();

    if (shouldConnect) {
      if (network === 'web') {
        const rawDomain = (body.handle || brand.websiteDomain || '').trim();
        const limited = await enforceRateLimit({
          repo, reply, bucketKey: 'rl:web-verify:' + user.userId, maxHits: 10, windowSeconds: 60,
          message: 'Too many website checks. Try again in a minute.'
        });
        if (limited) return limited;
        const check = await verifyLiveWebsiteTracker({ rawUrl: rawDomain, trackingKey: brand.trackingKey || '' });
        if (!check.reachable || !check.domain || !check.keyMatched) {
          reply.code(400);
          return { error: 'Install the matching tracker on the website before connecting.' };
        }
        const cleanDomain = check.domain;
        target.connected = true;
        target.verified = true;
        target.authMode = 'tracker';
        target.accountHandle = cleanDomain;
        target.accountId = brand.trackingKey || `web-${brand.blogId}`;
        target.lastSync = nowIso;
        brand.websiteDomain = cleanDomain;
        recordInitialMetricSnapshot(access.owner.workspace, brand, 'web', 0);
        await repo.saveUser(access.owner);
        return { data: target, detail: `Website tracker linked to ${cleanDomain}` };
      }

      const verified = await verifyAndConnectRealChannel({
        repo,
        env: req.env,
        userId: access.owner.userId,
        workspace: access.owner.workspace,
        brand,
        network,
        handle: body.handle,
        accessToken: body.accessToken,
        accountId: body.accountId
      });
      if (!verified.ok) {
        reply.code(400);
        return { error: verified.error };
      }

      await repo.saveUser(access.owner);
      return { data: target, detail: verified.detail };
    } else {
      // The stored series stays attributed to the account that is leaving (#128).
      endMetricAccount(access.owner.workspace, brand, network, nowIso);
      target.connected = false;
      target.verified = false;
      target.authMode = undefined;
      target.accountHandle = null;
      target.accountId = null;
      target.lastSync = null;
      await repo.deleteOAuthCredential(brand.blogId, network);
      await repo.saveUser(access.owner);
      return { data: target };
    }
  });

  /**
   * One engagement KPI from an explicit metric set. The label names the set and its denominator, the
   * text shows the actual numerator and denominator, and a missing denominator is shown as a dash:
   * it is never swapped for another one under the same label.
   */
  function buildEngagementKpi(
    engagement: CanonicalBrandMetrics['engagement'],
    scope: 'brand' | 'organic' | 'web' | 'paid'
  ): { id: string; label: string; value: string; deltaText: string } {
    const fmt = (n: number) => n.toLocaleString('en-US');
    const describe = (set: EngagementSet): string => {
      const parts: string[] = [];
      if (set.rate !== null && set.denominator !== null) {
        parts.push(`${fmt(set.numerator)} interactions ÷ ${fmt(set.denominator)} ${set.denominatorKind}`);
      } else if (set.missingInteractionDays > 0 && !set.uncoveredInteractions) {
        parts.push('Interactions unavailable on days with measured reach');
      } else {
        parts.push(`${fmt(set.numerator + set.uncoveredInteractions)} interactions, ${set.denominatorKind} unavailable`);
      }
      if (set.missingInteractionDays > 0) {
        parts.push(`covers ${set.coveredDays} of ${set.activeDays} account-days, ${set.missingInteractionDays} missing interactions`);
      } else if (set.activeDays !== null && set.activeDays > 0 && set.coveredDays !== null && set.coveredDays < set.activeDays) {
        parts.push(`covers ${set.coveredDays} of ${set.activeDays} days with interactions`);
      }
      if (set.excludedAccounts.length > 0) {
        parts.push(`${set.excludedAccounts.length} account(s) without a matching audience excluded`);
      }
      if (set.rate !== null && set.uncoveredInteractions > 0) {
        parts.push(`${fmt(set.uncoveredInteractions)} interactions without a denominator left out`);
      }
      return parts.join(' · ');
    };
    const pct = (set: EngagementSet) => (set.rate === null ? '—' : `${set.rate.toFixed(2)}%`);
    const socialLabel = `Social Engagement Rate (by ${engagement.mode === 'FOLLOWERS' ? 'followers' : 'daily reach'})`;
    const webLabel = 'Website Engagement Rate (by pageviews)';
    const paidLabel = 'Paid Interaction Rate (by impressions)';
    const social = engagement.organicSocial;
    const web = engagement.web;
    const paid = engagement.paid;

    if (scope === 'web') {
      return web
        ? { id: 'engagement', label: webLabel, value: pct(web), deltaText: describe(web) }
        : { id: 'engagement', label: webLabel, value: '—', deltaText: 'No website data in this window' };
    }
    if (scope === 'paid') {
      return paid
        ? { id: 'engagement', label: paidLabel, value: pct(paid), deltaText: describe(paid) }
        : { id: 'engagement', label: paidLabel, value: '—', deltaText: 'No paid delivery reported in this window' };
    }
    if (scope === 'organic') {
      return social
        ? { id: 'engagement', label: socialLabel, value: pct(social), deltaText: describe(social) }
        : { id: 'engagement', label: socialLabel, value: '—', deltaText: 'No interactions imported for this channel' };
    }
    // Brand: organic social is the headline when it has any activity or denominator; a connected
    // channel with nothing recorded does not displace the website's own ratio. The other sets are
    // stated next to it, each with its own denominator, never blended in.
    const socialHasData =
      social !== null && (social.numerator > 0 || social.uncoveredInteractions > 0 || social.denominator !== null);
    const extras = (skip: 'social' | 'web') =>
      [
        skip !== 'web' && web ? `Website: ${pct(web)} of pageviews` : null,
        paid ? `Paid: ${pct(paid)} of impressions` : null
      ].filter(Boolean);
    if (social && (socialHasData || !web)) {
      return {
        id: 'engagement',
        label: socialLabel,
        value: pct(social),
        deltaText: [describe(social), ...extras('social')].join(' · ')
      };
    }
    if (web) {
      return {
        id: 'engagement',
        label: webLabel,
        value: pct(web),
        deltaText: [describe(web), ...extras('web')].join(' · ')
      };
    }
    return {
      id: 'engagement',
      label: 'Engagement Rate',
      value: '—',
      deltaText: paid ? `Paid: ${pct(paid)} of impressions` : 'No engagement data in this window'
    };
  }

  // ==========================================
  // Analytics / Evolution & Hashtags
  // ==========================================
  app.get('/api/v2/evolution/summary', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };

    const q = (req.query ?? {}) as {
      blogId?: string;
      network?: string;
      days?: string;
      dateFrom?: string;
      dateTo?: string;
      accountId?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const workspace = access.owner.workspace;
    const brand = access.brand;

    const network = (q.network || 'brandSummary').trim();
    if (network !== 'brandSummary' && !isNetworkKey(network)) {
      reply.code(400);
      return { error: 'Unsupported network.' };
    }
    // One interval parser for the summary, the CSV export and report generation (#145).
    const interval = resolveReportingInterval({
      days: q.days,
      dateFrom: q.dateFrom,
      dateTo: q.dateTo,
      timeZone: brand.timezone
    });
    if (!interval.ok) {
      reply.code(400);
      return { error: interval.error };
    }
    const hasCustomRange = interval.custom;
    const days = interval.days;
    const rangeDays = interval.days;
    const { dateFrom, dateTo, prevDateFrom, prevDateTo } = interval;

    const accountFilter = network === 'brandSummary' ? undefined : q.accountId?.trim() || undefined;
    const rawPostInventory = await readPostWindow(repo, brand, dateFrom, dateTo,
      network === 'brandSummary' ? undefined : network as NetworkKey);
    // How far back each channel's post list has been read, against the start of this window.
    const brandPostCoverage = describePostInventoryCoverage(
      workspace,
      brand,
      POST_INVENTORY_NETWORKS,
      dateFrom,
      rawPostInventory,
      accountFilter
    );
    const postInventory = premergePostInventory(workspace.topPosts ?? [], rawPostInventory);
    const channelPostCoverage = brandPostCoverage.filter((c) => c.network === network);

    const current = await computeCanonicalBrandMetrics({
      repo,
      workspace,
      brand,
      network,
      dateFrom,
      dateTo,
      fillMissingDates: true,
      accountId: accountFilter,
      postInventory,
      skipPublicationCounts: true
    });
    const deliveryLabel = current.deliveryUnit === 'views' ? 'Views' : current.deliveryUnit === 'pageviews' ? 'Pageviews' : 'Impressions';
    // Accounts behind the figures: a past period keeps the account it was measured for (#128).
    const accountsInWindow = current.accounts.map((a) => ({
      network: a.network,
      accountId: a.accountId,
      handle: a.handle,
      current: a.current,
      ambiguous: a.ambiguous,
      firstDate: a.firstDate,
      lastDate: a.lastDate
    }));
    const describeAccount = (a: { handle: string | null; accountId: string; ambiguous: boolean }) =>
      a.ambiguous ? 'an earlier account that can no longer be identified' : a.handle || a.accountId;
    const formerAccounts = accountsInWindow.filter((a) => !a.current);
    // Website history that is not (fully) retained is labelled, never shown as a measured zero.
    const webCov = current.webCoverage;
    const webHistoryNotice =
      webCov && (webCov.unretainedDays > 0 || webCov.reachUnavailableDays > 0 || webCov.sources.legacy_snapshot > 0)
        ? [
            webCov.unretainedDays > 0
              ? `Website: ${webCov.unretainedDays} day(s) before ${webCov.retainedFrom} have no retained history (unknown, not zero).`
              : null,
            webCov.reachUnavailableDays > 0
              ? `Website: unique visitors are unavailable for ${webCov.reachUnavailableDays} day(s) older than the ${webCov.rawRetentionDays}-day raw event retention; pageviews and interactions of those days are kept.`
              : null,
            webCov.sources.legacy_snapshot > 0
              ? `Website: ${webCov.sources.legacy_snapshot} day(s) come from an older stored snapshot without event coverage.`
              : null
          ]
            .filter(Boolean)
            .join(' ')
        : null;
    // Collector requests rejected by a rate limit in this range: the website totals are a lower bound.
    const webCollection =
      network === 'brandSummary' || network === 'web'
        ? summarizeCollectDrops(await repo.listCollectDrops(brand.blogId, dateFrom, dateTo))
        : null;
    const webDropNotice =
      webCollection && webCollection.rejectedRequests > 0
        ? `Website: coverage is partial. At least ${webCollection.rejectedRequests} tracking request(s) were rejected by the collector's rate limit on ${webCollection.days} day(s) in this range, so website totals are a lower bound.`
        : null;
    const historyNotice =
      formerAccounts.length > 0
        ? `Includes stored history measured for accounts that are no longer connected: ${formerAccounts
            .map((a) => `${brand.connections[a.network]?.label ?? a.network} (${describeAccount(a)}, ${a.firstDate} to ${a.lastDate})`)
            .join('; ')}.`
        : null;

    if (network === 'brandSummary') {
      if (!current.connected) {
        return {
          data: {
            connected: false,
            network,
            brandName: brand.name,
            isSample: false,
            periodLabel: hasCustomRange ? `${dateFrom} to ${dateTo}` : `Last ${days} days`,
            comparisonPeriodLabel: `Previous ${rangeDays} days`,
            connectedCount: 0,
            kpis: [],
            series: [],
            topPosts: []
          }
        };
      }

      const previous = await computeCanonicalBrandMetrics({
        comparisonUnit: current.deliveryUnit,
        repo,
        workspace,
        brand,
        network: 'brandSummary',
        dateFrom: prevDateFrom,
        dateTo: prevDateTo,
        fillMissingDates: false,
        postInventory,
        skipPublicationCounts: true
      });

      // Channels that are connected but import no daily analytics are named, not counted as zeros.
      const unavailableChannels = current.unavailable.map((u) => ({
        network: u.network,
        label: brand.connections[u.network]?.label ?? u.network,
        metrics: u.metrics,
        reason: u.reason
      }));
      const excludedChannels = unavailableChannels.filter((u) => u.metrics.length >= 5);
      const platformChannelCount =
        current.connectedNetworks.length + current.historicalNetworks.length - (current.paid?.networks.length ?? 0);
      const paidText = current.paid
        ? ` · paid delivery reported separately: ${current.paid.impressions?.toLocaleString('en-US') ?? 'unavailable'} impressions, ${current.paid.reach?.toLocaleString('en-US') ?? 'unavailable'} daily reach`
        : '';
      // Like for like (#146): a day is compared only when the same channel was measured on the
      // matching day of both periods, so a partly imported previous period cannot inflate growth.
      const comparison = comparePeriodsLikeForLike(current, previous, rangeDays);
      const periodText = hasCustomRange ? `${dateFrom} to ${dateTo}` : `last ${days} days`;
      let comparisonText: string;
      if (comparison.basis === 'unavailable') {
        // No previous measurement at all reads as before; a previous period that exists but shares
        // no measured day (or sums to zero) is said to be not comparable, never shown as a change.
        comparisonText =
          comparison.previousOnlyChannelDays + comparison.comparedChannelDays > 0
            ? `Recorded over ${periodText} · no like-for-like comparison with the previous ${rangeDays} days (no shared measured days, or a zero baseline)`
            : `Recorded over ${periodText}`;
      } else {
        const pct = comparison.changePct!.toFixed(1);
        const signed = `${Number(pct) >= 0 ? '+' : ''}${pct}%`;
        if (comparison.basis === 'full') {
          comparisonText = `${signed} vs previous ${rangeDays} days`;
        } else {
          const unit =
            comparison.channels > 1
              ? 'channel-days'
              : comparison.accounts > 1
                ? 'account-days'
                : 'days';
          const [done, all] =
            comparison.channels > 1 || comparison.accounts > 1
              ? [comparison.comparedAccountDays, comparison.expectedAccountDays]
              : [comparison.comparedDays, comparison.periodDays];
          comparisonText = `${signed} vs previous ${rangeDays} days, like for like on the ${done} of ${all} ${unit} measured in both periods (${comparison.currentValue.toLocaleString('en-US')} vs ${comparison.previousValue.toLocaleString('en-US')}); the rest is not comparable`;
        }
      }
      const engagementKpi = buildEngagementKpi(current.engagement, 'brand');
      const presentedTopPosts = presentPostRows(
        selectPostsPublishedInWindow(workspace, brand, null, dateFrom, dateTo, postInventory),
        brand.engagementRatioMode
      );
      const commandCenter = await buildBrandCommandCenter({ repo, workspace, brand });
      const contentIntelligence = buildBrandContentIntelligence({
        brand,
        rows: presentedTopPosts
      });

      return {
        data: {
          connected: true,
          network,
          brandName: brand.name,
          isSample: false,
          periodLabel: hasCustomRange ? `${dateFrom} to ${dateTo}` : `Last ${days} days`,
          comparisonPeriodLabel: `Previous ${rangeDays} days`,
          connectedCount: current.connectedNetworks.length,
          kpis: [
            {
              id: 'impressions',
              label: `Total ${deliveryLabel}`,
              unit: current.deliveryUnit,
              value: measuredTotal(current, 'impressions') ?? '—',
              deltaText: `${comparisonText}${current.paid ? ' · platform totals; ad networks excluded to avoid counting paid exposure twice' : ''}`
            },
            {
              id: 'reach',
              // Additive: one person reached on two days or two channels is counted twice.
              label: 'Daily Reach (summed)',
              value: measuredTotal(current, 'reach') ?? '—',
              deltaText: `Sum of daily reach across ${platformChannelCount} channel(s); not unique people for the period${
                excludedChannels.length > 0
                  ? ` · excludes ${excludedChannels.length} without an analytics import`
                  : ''
              }${paidText}`
            },
            {
              id: 'followers',
              label: 'Audience',
              // A stock: every account's last known count as of the end of the window. Website
              // visitors are a daily count and are reported on the Website channel, not here.
              value: current.followersObserved ? current.latestFollowers : '—',
              deltaText: !current.followersObserved
                ? 'No connected channel has reported an audience count yet'
                : `${
                    current.followersDeltaAvailable
                      ? `${current.followersDelta >= 0 ? '+' : ''}${current.followersDelta} net in ${hasCustomRange ? 'window' : `last ${days} days`}${
                          current.followersDeltaAccounts < current.followersAccounts
                            ? ` (${current.followersDeltaAccounts} of ${current.followersAccounts} accounts have a baseline)`
                            : ''
                        }`
                      : 'Net change unavailable: no opening balance and no second observation in this window'
                  } · as of ${current.followersAsOf}`
            },
            engagementKpi,
            ...Object.entries(current.deliveryTotals)
              .filter(([unit, total]) => unit !== current.deliveryUnit && total !== null)
              .map(([unit, value]) => ({ id: unit, unit, label: unit === 'views' ? 'Views' : 'Pageviews', value, deltaText: periodText }))
          ],
          deliveryUnit: current.deliveryUnit,
          deliveryTotals: current.deliveryTotals,
          series: presentDailySeries(current.series),
          dayCoverage: summarizeDayCoverage(current.series),
          interval: { dateFrom, dateTo, days: rangeDays },
          comparison: { ...comparison, previousDateFrom: prevDateFrom, previousDateTo: prevDateTo },
          reachBasis: current.reachBasis,
          dayConvention: current.dayConvention,
          webCoverage: current.webCoverage,
          webUniqueVisitors: current.webUniqueVisitors,
          paidTotals: current.paid,
          engagement: current.engagement,
          unavailableChannels,
          accounts: accountsInWindow,
          historicalNetworks: current.historicalNetworks,
          analyticsNotice:
            [
              unavailableChannels.length > 0
                ? `Not included in these totals: ${unavailableChannels
                    .map((u) => `${u.label} (${u.metrics.length >= 5 ? 'no analytics import' : u.metrics.join(', ')})`)
                    .join('; ')}.`
                : null,
              historyNotice,
              webHistoryNotice,
              webDropNotice
            ]
              .filter(Boolean)
              .join(' ') || null,
          webCollection,
          topPostsBasis: 'published_in_window' as const,
          topPostsCoverage: brandPostCoverage,
          topPostsNotice: postInventoryNotice(brand, brandPostCoverage),
          topPosts: presentedTopPosts,
          commandCenter,
          contentIntelligence
        }
      };
    }

    const targetConn = brand.connections[network as NetworkKey];
    if (!targetConn || !current.connected) {
      return {
        data: {
          connected: false,
          network,
          networkLabel: targetConn?.label ?? network,
          brandName: brand.name,
          isSample: false,
          periodLabel: hasCustomRange ? `${dateFrom} to ${dateTo}` : `Last ${days} days`,
          comparisonPeriodLabel: `Previous ${rangeDays} days`,
          kpis: [],
          series: [],
          topPosts: []
        }
      };
    }

    const channelGap = current.unavailable.find((u) => u.network === network);
    const notImported = (field: 'impressions' | 'reach' | 'interactions' | 'clicks' | 'followers') =>
      Boolean(channelGap?.metrics.includes(field));
    const notImportedText = `Not imported for ${targetConn.label}`;
    const metricAvailability = {
      impressions: notImported('impressions') || measuredTotal(current, 'impressions') === null ? 'unavailable' : 'imported',
      reach: notImported('reach') || (!current.providerPeriodReach && measuredTotal(current, 'reach') === null) ? 'unavailable' : 'imported',
      interactions: notImported('interactions') || measuredTotal(current, 'interactions') === null ? 'unavailable' : 'imported',
      clicks: notImported('clicks') || measuredTotal(current, 'clicks') === null ? 'unavailable' : 'imported',
      followers: notImported('followers') ? 'unavailable' : 'imported'
    };
    const noDailySeries =
      notImported('impressions') && notImported('reach') && notImported('interactions') && notImported('clicks');

    const engagementKpi = buildEngagementKpi(
      current.engagement,
      network === 'web' ? 'web' : isPaidNetwork(network as NetworkKey) ? 'paid' : 'organic'
    );

    return {
      data: {
        connected: true,
        network,
        networkLabel: targetConn.label,
        accountHandle: accountFilter && accountFilter !== targetConn.accountId
          ? accountsInWindow.find((a) => a.accountId === accountFilter)?.handle ?? null
          : targetConn.accountHandle,
        deliveryUnit: current.deliveryUnit,
        deliveryTotals: current.deliveryTotals,
        connectionActive: Boolean(targetConn.connected || network === 'web'),
        accounts: accountsInWindow,
        accountFilter: (q.accountId || '').trim() || null,
        brandName: brand.name,
        isSample: false,
        periodLabel: hasCustomRange ? `${dateFrom} to ${dateTo}` : `Last ${days} days`,
        comparisonPeriodLabel: `Previous ${rangeDays} days`,
        kpis: [
          {
            id: 'impressions',
            label: `${targetConn.label} ${deliveryLabel}`,
            unit: current.deliveryUnit,
            value: notImported('impressions') ? '—' : measuredTotal(current, 'impressions') ?? '—',
            deltaText: notImported('impressions')
              ? notImportedText
              : hasCustomRange
                ? `${dateFrom} to ${dateTo}`
                : `Last ${days} days`
          },
          {
            id: 'reach',
            // Website: distinct visitors over the whole window when raw events cover it.
            // Social and paid: provider period-unique reach when an imported range matches the window,
            // otherwise the provider's daily reach summed (explicitly labelled not period-unique).
            label:
              network === 'web'
                ? current.webUniqueVisitors?.basis === 'period_distinct'
                  ? 'Unique Visitors'
                  : 'Daily Visitors (summed)'
                : current.providerPeriodReach
                  ? 'Unique Reach (Period)'
                  : 'Daily Reach (summed)',
            value: notImported('reach')
              ? '—'
              : network === 'web' && current.webUniqueVisitors
                ? current.webUniqueVisitors.value ?? '—'
                : current.providerPeriodReach
                  ? current.providerPeriodReach.value
                  : measuredTotal(current, 'reach') ?? '—',
            deltaText: notImported('reach')
              ? notImportedText
              : network === 'web'
                ? current.webUniqueVisitors?.basis === 'period_distinct'
                  ? `Distinct visitors over the whole period · ${targetConn.accountHandle ?? 'website'}`
                  : `Daily visitors on ${webCov?.visitorDates.length ?? 0} measured days (full-period identities unavailable) · ${targetConn.accountHandle ?? 'website'}`
                : current.providerPeriodReach
                  ? `Provider period-unique reach (${current.providerPeriodReach.since} to ${current.providerPeriodReach.until}; ${current.providerPeriodReach.metric}) · summed daily reach: ${measuredTotal(current, 'reach')?.toLocaleString('en-US') ?? 'unavailable'}`
                  : `Sum of daily reach on ${current.series.filter(pt => pt.measuredFields?.includes('reach')).length} of ${rangeDays} days (not unique people) · ${accountsInWindow.map(describeAccount).join(', ') || accountFilter || targetConn.accountHandle || 'stored history'}`
          },
          {
            id: 'followers',
            label: network === 'web' ? 'Visitors (latest day)' : 'Followers',
            value:
              network === 'web'
                ? (current.webVisitorsLatestDay?.visitors ?? '—')
                : !current.followersObserved
                  ? '—'
                  : current.latestFollowers,
            deltaText:
              network === 'web'
                ? current.webVisitorsLatestDay
                  ? `Visitors on ${current.webVisitorsLatestDay.date} · a daily count, not an audience`
                  : 'No visitors recorded in this window'
                : notImported('followers')
                  ? notImportedText
                  : !current.followersObserved
                    ? 'Not returned by the provider yet'
                    : `${
                        current.followersDeltaAvailable
                          ? `${current.followersDelta >= 0 ? '+' : ''}${current.followersDelta} net`
                          : 'Net change unavailable: no opening balance and no second observation'
                      } · as of ${current.followersAsOf} · synced ${targetConn.lastSync?.slice(0, 10) ?? 'never'}`
          },
          notImported('interactions')
            ? { id: 'engagement', label: 'Engagement Rate', value: '—', deltaText: notImportedText }
            : engagementKpi
        ],
        series: noDailySeries ? [] : presentDailySeries(current.series),
        dayCoverage: noDailySeries ? null : summarizeDayCoverage(current.series),
        interval: { dateFrom, dateTo, days: rangeDays },
        engagement: current.engagement,
        reachBasis: current.reachBasis,
        providerPeriodReach: current.providerPeriodReach,
        dayConvention: current.dayConvention,
        webCoverage: current.webCoverage,
        webUniqueVisitors: current.webUniqueVisitors,
        metricAvailability,
        analyticsNotice: [channelGap ? channelGap.reason : null, historyNotice, webHistoryNotice, webDropNotice,
          network === 'instagram' && (!accountFilter || accountFilter === targetConn.accountId)
            ? instagramCoverageNotice(workspace.metricSnapshots?.[String(brand.blogId)]?.instagram)
            : null].filter(Boolean).join(' ') || null,
        webCollection,
        topPostsBasis: 'published_in_window' as const,
        topPostsCoverage: channelPostCoverage,
        topPostsNotice: postInventoryNotice(brand, channelPostCoverage),
        topPosts: presentPostRows(
          selectPostsPublishedInWindow(workspace, brand, network as NetworkKey, dateFrom, dateTo, postInventory, accountFilter),
          brand.engagementRatioMode
        )
      }
    };
  });

  app.get('/api/v2/evolution/deep-dive', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as {
      blogId?: string;
      network?: string;
      days?: string;
      dateFrom?: string;
      dateTo?: string;
      compare?: string;
      compareFrom?: string;
      compareTo?: string;
      accountId?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const workspace = access.owner.workspace;
    const brand = access.brand;
    const network = (q.network || '').trim() as NetworkKey;
    if (!isNetworkKey(network) || !Object.hasOwn(brand.connections, network)) {
      reply.code(400);
      return { error: 'Valid single-channel network parameter is required.' };
    }

    const interval = resolveReportingInterval({
      days: q.days,
      dateFrom: q.dateFrom,
      dateTo: q.dateTo,
      timeZone: brand.timezone
    });
    if (!interval.ok) {
      reply.code(400);
      return { error: interval.error };
    }

    let compareRange: { dateFrom: string; dateTo: string } | null = null;
    if (q.compareFrom || q.compareTo) {
      const parsedCompare = resolveReportingInterval({
        dateFrom: q.compareFrom,
        dateTo: q.compareTo,
        timeZone: brand.timezone
      });
      if (!parsedCompare.ok) {
        reply.code(400);
        return { error: parsedCompare.error };
      }
      compareRange = { dateFrom: parsedCompare.dateFrom, dateTo: parsedCompare.dateTo };
    } else if ((q.compare || 'previous').trim().toLowerCase() !== 'none') {
      compareRange = { dateFrom: interval.prevDateFrom, dateTo: interval.prevDateTo };
    }

    const rawDeepInventory = await readPostWindow(repo, brand, interval.dateFrom, interval.dateTo, network, compareRange);
    const postInventory = premergePostInventory(workspace.topPosts ?? [], rawDeepInventory);
    const data = await buildEvolutionDeepDive({
      repo,
      workspace,
      brand,
      network,
      dateFrom: interval.dateFrom,
      dateTo: interval.dateTo,
      compareRange,
      accountId: (q.accountId || '').trim() || undefined,
      postInventory
    });
    return { data };
  });

  app.get('/api/v2/hashtags/historical', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    // Figures are recomputed on every read, against the tracker's own network (#148).
    const postInventory = await repo.listPostInventory(access.brand.blogId, { allPages: true });
    const tagIndex = indexTaggedPublications(access.owner.workspace, access.brand, postInventory);
    return {
      data: access.owner.workspace.hashtags
        .filter((h) => h.blogId === access.brand.blogId)
        .map((h) => presentHashtagTracker(h, tagIndex))
    };
  });

  app.post('/api/v2/hashtags/historical', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      hashtag?: string;
      network?: 'instagram' | 'twitter' | 'tiktok';
    };
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const tag = normalizeTag(body.hashtag);
    if (!tag) {
      reply.code(400);
      return { error: 'Hashtag cannot be empty.' };
    }
    const network = body.network || 'instagram';
    if (!['instagram', 'twitter', 'tiktok'].includes(network)) {
      reply.code(400);
      return { error: 'Hashtag tracking supports Instagram, TikTok and X.' };
    }
    const blogId = access.brand.blogId;
    // Only the definition is stored. Counts are computed when the tracker is read; the stored
    // zeros are placeholders that no response returns.
    const created: HashtagTrack = {
      id: randomToken('ht', 4),
      blogId,
      // Stored as typed with a single leading #; matching is case-insensitive on the exact token.
      hashtag: `#${String(body.hashtag).trim().replace(/^#+/, '')}`,
      network,
      postsCount: 0,
      impressions: 0,
      trackedAt: new Date().toISOString()
    };
    access.owner.workspace.hashtags.unshift(created);
    await repo.saveUser(access.owner);
    const postInventory = await repo.listPostInventory(access.brand.blogId, { allPages: true });
    return { data: presentHashtagTracker(created, indexTaggedPublications(access.owner.workspace, access.brand, postInventory)) };
  });

  // ==========================================
  // Reports & Downloads (Plan Quota Enforced)
  // ==========================================
  app.get('/api/v2/reports/templates/system', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    // Name and sections come from the stored copy; the description and what each section can
    // deliver come from the current catalogue, so an older stored promise is not shown.
    return {
      data: user.workspace.systemTemplates.map((tpl) => {
        const current = SYSTEM_REPORT_TEMPLATES.find((t) => t.id === tpl.id);
        return describeTemplate(current ? { ...tpl, description: current.description } : tpl);
      })
    };
  });

  app.get('/api/v2/reports/templates/custom', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.customTemplates.map(describeTemplate) };
  });

  app.post('/api/v2/reports/templates/custom', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { name?: string; description?: string; sections?: string[] };
    if (!body.name?.trim()) {
      reply.code(400);
      return { error: 'Template name is required.' };
    }
    const tpl = {
      id: randomToken('tpl', 4),
      name: body.name.trim(),
      description: body.description?.trim() || 'Custom report layout',
      kind: 'custom' as const,
      sections: body.sections?.length ? body.sections : ['Brand Summary KPIs', 'Top Posts']
    };
    user.workspace.customTemplates.unshift(tpl);
    await repo.saveUser(user);
    return { data: tpl };
  });

  app.get('/api/v2/reports/history', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return {
      data: access.owner.workspace.reportsHistory
        .filter((r) => r.blogId === access.brand.blogId)
        .map(({ dailyRows, ...r }) => ({
          ...r,
          // The archived rows stay server-side; the list only says whether a breakdown was archived.
          hasArchivedBreakdown: Array.isArray(dailyRows),
          format: 'PDF' as const
        }))
    };
  });

  app.post('/api/v2/reports/generate', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };

    const body = (req.body ?? {}) as {
      blogId?: number;
      title?: string;
      templateId?: string;
      format?: string;
      dateFrom?: string;
      dateTo?: string;
    };
    const requestedFormat = typeof body.format === 'string' && body.format.trim() ? body.format.trim().toUpperCase() : 'PDF';
    if (requestedFormat !== 'PDF') {
      reply.code(400);
      return { error: 'Only PDF report exports are currently supported. PPTX export is not yet available.' };
    }

    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    if (user.role !== 'ADMIN' && access.owner.plan === 'FREE') {
      reply.code(403);
      return { error: 'Report exports require Starter plan or higher. Upgrade in Subscription & Plan.' };
    }
    const brand = access.brand;

    // Same parser as the Evolution summary and CSV: default = last 30 days inclusive of today; an
    // invalid, reversed or oversized interval is rejected instead of archived as a READY zero report.
    const interval = resolveReportingInterval({
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
      timeZone: brand.timezone
    });
    if (!interval.ok) {
      reply.code(400);
      return { error: interval.error };
    }
    const from = interval.dateFrom;
    const to = interval.dateTo;

    // The template decides what the document contains. An unknown id is refused instead of being
    // archived under a name whose sections were never resolved.
    const templateId = typeof body.templateId === 'string' && body.templateId.trim() ? body.templateId.trim() : 'tpl-monthly';
    const template =
      access.owner.workspace.systemTemplates.find((t) => t.id === templateId) ??
      SYSTEM_REPORT_TEMPLATES.find((t) => t.id === templateId) ??
      access.owner.workspace.customTemplates.find((t) => t.id === templateId) ??
      user.workspace.customTemplates.find((t) => t.id === templateId);
    if (!template) {
      reply.code(400);
      return { error: 'Unknown report template.' };
    }

    const metrics = await computeCanonicalBrandMetrics({
      repo,
      workspace: access.owner.workspace,
      brand,
      network: 'brandSummary',
      dateFrom: from,
      dateTo: to,
      fillMissingDates: false
    });

    const report: ReportArchiveItem = {
      id: randomToken('rep', 4),
      blogId: brand.blogId,
      title: body.title?.trim() || `${brand.name} Performance Report`,
      templateId,
      format: 'PDF',
      dateFrom: from,
      dateTo: to,
      createdAt: new Date().toISOString(),
      status: 'READY',
      summaryMetrics: {
        impressions: measuredTotal(metrics, 'impressions'),
        deliveryUnit: metrics.deliveryUnit,
        deliveryTotals: metrics.deliveryTotals,
        reach: measuredTotal(metrics, 'reach'),
        followersDelta: metrics.followersDeltaAvailable ? metrics.followersDelta : null,
        postsPublished: metrics.postsPublished
      },
      publications: metrics.publications,
      // Frozen from the same calculation as the headline: download renders exactly these rows.
      dailyRows: snapshotReportDailyRows(metrics.series),
      // What each section of the chosen template delivers for this window, frozen with the rest.
      sections: resolveReportSections({
        template,
        workspace: access.owner.workspace,
        brand,
        dateFrom: from,
        dateTo: to
      })
    };
    access.owner.workspace.reportsHistory.unshift(report);
    let keptForBrand = 0;
    access.owner.workspace.reportsHistory = access.owner.workspace.reportsHistory.filter((item) => {
      if (item.blogId !== brand.blogId) return true;
      keptForBrand += 1;
      return keptForBrand <= 200;
    });
    await repo.saveUser(access.owner);
    return { data: report };
  });

  app.get('/api/v2/reports/:id/download', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(repo, user, (owner) => {
      const hit = owner.workspace.reportsHistory.find((r) => r.id === id);
      return hit ? { item: hit, blogId: hit.blogId } : null;
    });
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Report not found.' : found.error };
    }
    const report = found.item;
    const brand = found.owner.workspace.brands.find((b) => b.blogId === report.blogId);

    // The document is rendered from the archived snapshot only (headline + daily rows captured by
    // one calculation at generation). Live metrics are not read here.
    const pdfBytes = buildReportPdfBytes({
      report: { ...report, format: 'PDF' },
      brand
    });
    const safeFilename = `${report.id.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`;
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `attachment; filename="${safeFilename}"`);
    return {
      __binaryResponse: true,
      bytes: pdfBytes,
      contentType: 'application/pdf',
      cacheControl: 'private, no-store'
    } satisfies BinaryHttpPayload;
  });

  app.get('/api/v2/evolution/export.csv', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as {
      blogId?: string;
      network?: string;
      days?: string;
      dateFrom?: string;
      dateTo?: string;
      accountId?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const brand = access.brand;
    const network = (q.network || 'brandSummary').trim();
    const interval = resolveReportingInterval({
      days: q.days,
      dateFrom: q.dateFrom,
      dateTo: q.dateTo,
      timeZone: brand.timezone
    });
    if (!interval.ok) {
      reply.code(400);
      return { error: interval.error };
    }
    const { dateFrom, dateTo } = interval;

    const metrics = await computeCanonicalBrandMetrics({
      repo,
      workspace: access.owner.workspace,
      brand,
      network,
      dateFrom,
      dateTo,
      // The same date domain as the summary chart: every day of the interval, measured or not.
      fillMissingDates: true,
      accountId: network === 'brandSummary' ? undefined : q.accountId
    });

    const csv = buildMetricsCsv({
      brandName: brand.name,
      network,
      series: metrics.series,
      deliveryUnit: metrics.deliveryUnit,
      accounts: network === 'brandSummary' || network === 'web' ? undefined : metrics.accounts,
      // A single provider-day channel follows the provider's calendar; everything else the brand's.
      dayTimeZone:
        metrics.dayConvention.providerDays.find((p) => p.network === network)?.timeZone ??
        metrics.dayConvention.timeZone
    });
    const today = localDateOf(Date.now(), brand.timezone);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header(
      'Content-Disposition',
      `attachment; filename="voution-${network.replace(/[^a-zA-Z0-9_-]/g, '')}-${today}.csv"`
    );
    return csv;
  });

  // ==========================================
  // Unified Inbox
  // ==========================================
  app.get('/api/v2/inbox/threads', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as {
      blogId?: string;
      status?: string;
      network?: string;
      subtype?: string;
      handoff?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    let threads = access.owner.workspace.inboxThreads.filter((t) => t.blogId === access.brand.blogId);
    if (q.status && q.status !== 'ALL') {
      threads = threads.filter((t) => t.status === q.status);
    }
    if (q.network && q.network !== 'ALL') {
      threads = threads.filter((t) => t.network === q.network);
    }
    if (q.subtype && q.subtype !== 'ALL') {
      if (q.subtype === 'messenger') {
        threads = threads.filter(
          (t) => t.channelSubtype === 'messenger' || (t.network === 'facebook' && t.channelType === 'DM')
        );
      } else {
        threads = threads.filter((t) => t.channelSubtype === q.subtype);
      }
    }
    if (q.handoff && q.handoff !== 'ALL') {
      threads = threads.filter((t) => (t.handoffStatus || 'BOT_READY') === q.handoff);
    }
    return { data: threads };
  });

  app.post('/api/v2/inbox/threads/:id/messages', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { text?: string };
    if (!body.text?.trim()) {
      reply.code(400);
      return { error: 'Reply message cannot be empty.' };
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

    const replyText = body.text.trim();
    let approvedInboxTaskId: string | null = null;
    let approvedInboxClaimIso = '';
    if (auth.authMethod === 'api_token') {
      const expectedHash = await computeActionPayloadHash('inbox_reply', {
        threadId: id,
        replyText
      });
      const claimIso = new Date().toISOString();
      approvedInboxClaimIso = claimIso;
      // SEC-07: Atomically reserve consumedAt BEFORE calling the external social API so parallel
      // REST token requests cannot fan out N replies from a single approved task.
      const reserved = await runAtomicUserMutation(
        repo,
        found.owner.userId,
        (fresh) => {
          const matched = fresh.workspace.reviewTasks.find((t) => {
            if (
              t.blogId !== found.blogId ||
              t.actionKind !== 'inbox_reply' ||
              t.status !== 'APPROVED' ||
              t.approvedVia !== 'human_session' ||
              t.stale ||
              t.actionPayloadHash !== expectedHash
            ) {
              return false;
            }
            if (!t.consumedAt) return true;
            return Boolean(getPendingNoWriteApprovalRelease(t, 'Reserved for REST inbox reply dispatch.'));
          });
          if (!matched) return { save: false, value: null as string | null };
          delete matched.noWriteEvidence;
          matched.consumedAt = claimIso;
          matched.executionDetail = 'Reserved for REST inbox reply dispatch.';
          return { save: true, value: matched.id };
        },
        { initialUser: found.owner }
      );
      if (!reserved?.value) {
        reply.code(403);
        return {
          code: 'APPROVAL_REQUIRED',
          error:
            'Sending inbox replies via API token requires an unconsumed human-approved ReviewTask matching the exact SHA-256 reply hash.'
        };
      }
      approvedInboxTaskId = reserved.value;
    }

    const isDmThread = found.item.channelType === 'DM';
    let delivery: Awaited<ReturnType<typeof dispatchOutboundSocialReply>>;
    try {
      delivery = await dispatchOutboundSocialReply({
        repo,
        env: req.env,
        blogId: found.blogId,
        network: found.item.network,
        channelType: found.item.channelType,
        mode: isDmThread ? 'dm' : 'comment_reply',
        recipientId: found.item.externalSenderId || (isDmThread ? found.item.externalTargetId : null) || null,
        commentId: isDmThread ? null : (found.item.externalCommentId || found.item.externalTargetId || null),
        text: replyText
      });
    } catch (err) {
      if (err instanceof PreDispatchReplyError && approvedInboxTaskId) {
        let releaseSaved = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await runAtomicUserMutation(repo, found.owner.userId, (fresh) => {
              const task = fresh.workspace.reviewTasks.find((t) => t.id === approvedInboxTaskId);
              if (task) {
                delete task.consumedAt;
                task.executionDetail = `Released after pre-dispatch credential error: ${err.message}`;
              }
              return { save: true, value: true };
            });
            releaseSaved = true;
            break;
          } catch {
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
            }
          }
        }
        if (!releaseSaved) {
          const evidenceSaved = await recordPendingNoWriteApprovalRelease(repo, found.owner.userId, approvedInboxTaskId, {
            claimIso: approvedInboxClaimIso,
            reservationDetail: 'Reserved for REST inbox reply dispatch.'
          });
          reply.code(503);
          return {
            code: 'APPROVAL_RELEASE_PENDING',
            confirmedNoWrite: true,
            taskId: approvedInboxTaskId,
            error:
              noWriteRecoveryMessage(evidenceSaved)
          };
        }
        throw err.causeErr;
      }
      throw err;
    }

    const msg = {
      id: randomToken('msg', 4),
      sender: 'operator' as const,
      authorName: user.name,
      text: replyText,
      sentAt: new Date().toISOString(),
      deliveryStatus: delivery.status,
      deliveryDetail: delivery.detail,
      externalMessageId: delivery.providerMessageId
    };

    const releasedPreDispatch =
      Boolean(approvedInboxTaskId) && delivery.status === 'FAILED' && delivery.noDispatch === true;
    const inboxSaveAttempts = releasedPreDispatch ? 3 : 1;
    let updated: { user: UserAccountRow; value: InboxThread | null } | null = null;
    let inboxSaveSucceeded = false;
    let lastInboxSaveErr: unknown;
    for (let attempt = 0; attempt < inboxSaveAttempts; attempt += 1) {
      try {
        updated = await runAtomicUserMutation(
          repo,
          found.owner.userId,
          (fresh) => {
            const thread = fresh.workspace.inboxThreads.find((t) => t.id === id);
            if (!thread) return { save: false, value: null };
            if (!releasedPreDispatch) {
              thread.messages.push(msg);
              if (delivery.status === 'SENT') {
                thread.status = 'PENDING';
              }
              if (thread.handoffStatus === 'NEEDS_HUMAN') {
                thread.handoffStatus = 'HUMAN_ACTIVE';
                thread.handoffAt = msg.sentAt;
              }
              thread.updatedAt = msg.sentAt;
            }
            if (approvedInboxTaskId) {
              const task = fresh.workspace.reviewTasks.find((t) => t.id === approvedInboxTaskId);
              if (task) {
                if (releasedPreDispatch) {
                  delete task.consumedAt;
                  task.executionDetail = `Released (not dispatched): ${delivery.detail}`;
                } else {
                  if (!task.consumedAt) task.consumedAt = msg.sentAt;
                  task.executionDetail = `Inbox reply ${delivery.status}: ${delivery.detail || 'dispatched'}`;
                }
              }
            }
            return { save: true, value: thread };
          }
        );
        inboxSaveSucceeded = true;
        break;
      } catch (saveErr) {
        lastInboxSaveErr = saveErr;
        if (attempt < inboxSaveAttempts - 1) {
          await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
        }
      }
    }
    if (!inboxSaveSucceeded) {
      if (releasedPreDispatch && approvedInboxTaskId) {
        const evidenceSaved = await recordPendingNoWriteApprovalRelease(repo, found.owner.userId, approvedInboxTaskId, {
          claimIso: approvedInboxClaimIso,
          reservationDetail: 'Reserved for REST inbox reply dispatch.'
        });
        reply.code(503);
        return {
          code: 'APPROVAL_RELEASE_PENDING',
          confirmedNoWrite: true,
          taskId: approvedInboxTaskId,
          error:
            noWriteRecoveryMessage(evidenceSaved)
        };
      }
      throw lastInboxSaveErr;
    }
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Conversation thread not found.' };
    }
    return { data: updated.value, delivery };
  });

  app.patch('/api/v2/inbox/threads/:id/status', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: 'UNREAD' | 'PENDING' | 'RESOLVED' };
    if (!body.status || !['UNREAD', 'PENDING', 'RESOLVED'].includes(body.status)) {
      reply.code(400);
      return { error: 'Thread status is required.' };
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
      return { error: found.status === 404 ? 'Thread not found or status missing.' : found.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const thread = fresh.workspace.inboxThreads.find((t) => t.id === id);
        if (!thread) return { save: false, value: null };
        thread.status = body.status!;
        return { save: true, value: thread };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Thread not found or status missing.' };
    }
    return { data: updated.value };
  });

  // ==========================================
  // Planner, Publishing, AutoLists & Best Times
  // ==========================================
  app.get('/api/v2/planner/capabilities', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: NETWORK_PUBLISH_CAPABILITIES };
  });

  app.get('/api/v2/planner/posts', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: ['plannerPosts', 'deletedPosts'] });
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, {
      ownerChunks: ['plannerPosts', 'deletedPosts']
    });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const posts = access.owner.workspace.plannerPosts
      .filter((p) => p.blogId === access.brand.blogId && !p.receiptCheckpoint)
      .sort((a, b) => {
        const msA = Date.parse(a.scheduledAt);
        const msB = Date.parse(b.scheduledAt);
        if (Number.isFinite(msA) && Number.isFinite(msB)) return msA - msB;
        return a.scheduledAt.localeCompare(b.scheduledAt);
      });
    // Surface why a post cannot be published right now (derived at read time, never stored): the
    // same hold the manual publish route enforces, so the planner can show the reason on a DRAFT.
    const held = new Set(await repo.listReconciliationHolds(access.owner.userId));
    const withHolds: Array<PlannerPost & {
      publishHold?: LegacyCoverPublishHold | { code: 'RECONCILE_HOLD'; networks: NetworkKey[]; reason: string }
    }> = [];
    // Index this brand's revision records (active and Trash) by parent post once per request, so
    // each hold check only reads the records that can belong to that post.
    const revisionRecords = indexRevisionRecordsByParent(
      [access.owner.workspace.plannerPosts, access.owner.workspace.deletedPosts],
      access.brand.blogId
    );
    for (const p of posts) {
      if (held.has(p.id)) {
        withHolds.push({ ...p, publishHold: {
          code: 'RECONCILE_HOLD', networks: p.networks,
          reason: 'Delivery uncertain. Check every destination. If absent everywhere, return to draft. Otherwise move to trash and recreate only for missing destinations.'
        } });
        continue;
      }
      const hold =
        p.status !== 'PUBLISHED' && (hasOutboundCoverFields(p.media) || revisionRecords.has(p.id))
          ? await resolveLegacyCoverPublishHold({
              plannerPosts: revisionRecords.get(p.id) ?? [],
              post: p,
              expectedDestinationAccountIds: resolvePostDestinationAccountIds(access.brand, p.networks)
            })
          : null;
      withHolds.push(hold ? { ...p, publishHold: hold } : p);
    }
    return { data: withHolds };
  });

  app.post('/api/v2/planner/posts', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const body = (req.body ?? {}) as Partial<PlannerPost> & { dstGapPolicy?: DstGapPolicy };
    const mediaList = Array.isArray(body.media) ? body.media : [];
    const cleanOverrides = sanitizeNetworkOverrides(body.networkOverrides);
    const allDestinationsAreStories =
      Array.isArray(body.networks) &&
      body.networks.length > 0 &&
      mediaList.length > 0 &&
      body.networks.every((net) => {
        const ov = cleanOverrides?.[net];
        if (net === 'instagram') return ov?.igPlacement === 'STORY' || ov?.postFormat === 'STORY';
        if (net === 'facebook') return ov?.fbPlacement === 'STORY' || ov?.postFormat === 'STORY';
        return false;
      });
    if ((!body.text?.trim() && !allDestinationsAreStories) || !body.scheduledAt || !body.networks?.length) {
      reply.code(400);
      return { error: 'Post copy, schedule date/time, and at least one network are required.' };
    }

    if (body.status !== undefined && body.status !== 'DRAFT' && body.status !== 'SCHEDULED') {
      reply.code(400);
      return {
        error:
          'New planner posts must start as DRAFT or SCHEDULED. Use the publish workflow to dispatch to connected networks.'
      };
    }
    const requestedStatus: 'DRAFT' | 'SCHEDULED' = body.status === 'DRAFT' ? 'DRAFT' : 'SCHEDULED';
    // API tokens / AI agents can only create drafts. Scheduling needs a signed-in human, either
    // directly or by approving a review task for the exact revision.
    const heldForApproval = auth.authMethod === 'api_token' && requestedStatus === 'SCHEDULED';
    const initialStatus: 'DRAFT' | 'SCHEDULED' = heldForApproval ? 'DRAFT' : requestedStatus;
    const imageCount = mediaList.filter((m) => m.type === 'IMAGE').length;
    if (body.networks.includes('instagram') && imageCount > 10) {
      reply.code(400);
      return {
        error: `Instagram supports at most 10 images per carousel post (${imageCount} attached).`
      };
    }
    if (body.networks.includes('tiktok') && imageCount > 35) {
      reply.code(400);
      return {
        error: `TikTok supports at most 35 images per photo carousel (${imageCount} attached).`
      };
    }
    const rawIdem = req.headers?.['idempotency-key'] || body.idempotencyKey;
    const idempotencyKey =
      typeof rawIdem === 'string' && rawIdem.trim() ? rawIdem.trim().slice(0, 128) : undefined;

    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const resolvedSchedule = resolveZonedLocalDateTime(
      body.scheduledAt,
      access.brand.timezone || 'UTC',
      { dstGapPolicy: body.dstGapPolicy === 'shift-forward' ? 'shift-forward' : 'reject' }
    );
    if (!resolvedSchedule.ok) {
      reply.code(400);
      return {
        error: resolvedSchedule.error,
        ...(resolvedSchedule.reason === 'nonexistent_dst_time'
          ? {
              code: 'NONEXISTENT_DST_TIME',
              suggestedLocalTime: resolvedSchedule.suggestedLocalTime,
              suggestedUtcIso: resolvedSchedule.suggestedUtcIso
            }
          : {})
      };
    }
    const normalizedScheduledAt = resolvedSchedule.utcIso;

    const result = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        if (idempotencyKey) {
          const existing = fresh.workspace.plannerPosts.find(
            (p) => p.blogId === access.brand.blogId && p.idempotencyKey === idempotencyKey
          );
          if (existing) {
            return { save: false, value: { status: 200 as const, post: existing, replayed: true } };
          }
        }
        const quotaCheck = checkMonthlyPostQuota({
          owner: fresh,
          blogId: access.brand.blogId,
          scheduledAt: normalizedScheduledAt,
          targetStatus: initialStatus
        });
        if (!quotaCheck.allowed) {
          return {
            save: false,
            value: {
              status: 403 as const,
              error: quotaCheck.error
            }
          };
        }

        const post: PlannerPost = {
          id: randomToken('pln', 16),
          blogId: access.brand.blogId,
          scheduledAt: normalizedScheduledAt,
          text: (body.text ?? '').trim(),
          firstComment: body.firstComment?.trim() || '',
          media: mediaList,
          networks: body.networks!,
          status: initialStatus,
          notes: heldForApproval ? TOKEN_SCHEDULE_HOLD_NOTE : body.notes?.trim() || '',
          ...(cleanOverrides ? { networkOverrides: cleanOverrides } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          createdVia: auth.authMethod,
          lastEditedVia: auth.authMethod
        };
        fresh.workspace.plannerPosts.push(post);
        return { save: true, value: { status: 200 as const, post, replayed: false } };
      },
      { initialUser: access.owner }
    );

    if (!result) {
      reply.code(404);
      return { error: 'Account not found.' };
    }
    if (result.value.status === 403) {
      reply.code(403);
      return { error: result.value.error };
    }
    if (result.value.replayed) {
      reply.header('X-Idempotent-Replay', 'true');
    }
    // Derive the approval signal from the stored post, so an idempotent replay after a human
    // scheduled or published the draft does not claim it is still held.
    const stillHeld = heldForApproval && result.value.post.status === 'DRAFT';
    return {
      data: result.value.post,
      ...(result.value.replayed ? { replayed: true } : {}),
      ...(stillHeld ? { approvalRequired: true, approvalDetail: TOKEN_SCHEDULE_HOLD_ERROR } : {})
    };
  });

  app.patch('/api/v2/planner/posts/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<PlannerPost> & { dstGapPolicy?: DstGapPolicy };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.plannerPosts.find((p) => p.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Scheduled post not found.' : found.error };
    }
    const existingPost = found.item;
    const reconcile = (req.body as { confirmedAbsent?: boolean } | undefined)?.confirmedAbsent === true;
    const held = (await repo.listReconciliationHolds(found.owner.userId)).includes(id);
    if (held || reconcile) {
      if (!held || !reconcile || auth.authMethod === 'api_token' || body.status !== 'DRAFT') {
        reply.code(409);
        return { code: 'RECONCILE_HOLD', error: 'Refresh Planner and verify delivery before editing this post.' };
      }
      // A versioned draft save removes the held queue entry without dispatching anything.
      existingPost.status = 'DRAFT';
      await repo.saveUser(found.owner);
      return { data: existingPost };
    }
    if (existingPost.receiptCheckpoint) {
      reply.code(409);
      return {
        error: 'Internal publish receipt checkpoints cannot be edited, scheduled, or published directly.'
      };
    }

    let normalizedScheduledAt: string | undefined;
    if (typeof body.scheduledAt === 'string') {
      const targetBrand = found.owner.workspace.brands.find((b) => b.blogId === existingPost.blogId);
      const parsed = resolveZonedLocalDateTime(
        body.scheduledAt,
        targetBrand?.timezone || 'UTC',
        { dstGapPolicy: body.dstGapPolicy === 'shift-forward' ? 'shift-forward' : 'reject' }
      );
      if (!parsed.ok) {
        reply.code(400);
        return {
          error: parsed.error,
          ...(parsed.reason === 'nonexistent_dst_time'
            ? {
                code: 'NONEXISTENT_DST_TIME',
                suggestedLocalTime: parsed.suggestedLocalTime,
                suggestedUtcIso: parsed.suggestedUtcIso
              }
            : {})
        };
      }
      normalizedScheduledAt = parsed.utcIso;
    }

    if (
      body.status !== undefined &&
      body.status !== 'DRAFT' &&
      body.status !== 'SCHEDULED' &&
      body.status !== 'PUBLISHED' &&
      body.status !== 'FAILED'
    ) {
      reply.code(400);
      return { error: 'Invalid planner post status.' };
    }

    let publishedNow = false;
    let publishStatus: PlannerPost['status'] | undefined;
    let publishNotes: string | undefined;
    let publishDeliveryResults: PlannerPost['deliveryResults'];
    let dispatchedPublishSnapshot: PlannerPost | null = null;
    let prePublishBaseRevision: string | null = null;
    let prePublishContentRevision: string | null = null;
    let dispatchedPublishRevision: string | null = null;
    let dispatchedContentRevision: string | null = null;
    let archivedPriorRevisionPost: PlannerPost | null = null;
    let claimToken: string | null = null;
    let approvedPublishTaskId: string | null = null;

    const effectiveNetworks =
      Array.isArray(body.networks) && body.networks.length ? body.networks : existingPost.networks;
    const effectiveMedia = Array.isArray(body.media) ? body.media : existingPost.media;
    const effectiveImages = effectiveMedia.filter((m) => m.type === 'IMAGE').length;
    if (effectiveNetworks.includes('instagram') && effectiveImages > 10) {
      reply.code(400);
      return {
        error: `Instagram supports at most 10 images per carousel post (${effectiveImages} attached).`
      };
    }

    const hasOverridesPatch = Object.prototype.hasOwnProperty.call(body, 'networkOverrides');
    const nextOverridesPatch = hasOverridesPatch
      ? sanitizeNetworkOverrides(body.networkOverrides)
      : existingPost.networkOverrides;

    if (body.status === 'PUBLISHED' && existingPost.status !== 'PUBLISHED') {
      const targetBrand = found.owner.workspace.brands.find(
        (b) => b.blogId === existingPost.blogId && !b.deleted
      );
      if (!targetBrand) {
        reply.code(400);
        return { error: 'Cannot publish a post belonging to a deleted brand.' };
      }
      if (auth.authMethod === 'api_token') {
        const candidatePost: PlannerPost = {
          ...existingPost,
          text: typeof body.text === 'string' ? body.text.trim() : existingPost.text,
          scheduledAt: normalizedScheduledAt ?? existingPost.scheduledAt,
          firstComment: typeof body.firstComment === 'string' ? body.firstComment : existingPost.firstComment,
          networks: [...effectiveNetworks],
          media: effectiveMedia.map((m) => ({ ...m })),
          ...(nextOverridesPatch ? { networkOverrides: nextOverridesPatch } : { networkOverrides: undefined })
        };
        const candidateBrand = found.owner.workspace.brands.find((b) => b.blogId === existingPost.blogId);
        const candidateRevision = await computePlannerPostRevision(postToRevisionInput(candidatePost, candidateBrand));
        const matchedTask = found.owner.workspace.reviewTasks.find(
          (t) =>
            t.postId === existingPost.id &&
            t.blogId === existingPost.blogId &&
            t.status === 'APPROVED' &&
            t.approvedVia === 'human_session' &&
            !t.stale &&
            !t.consumedAt &&
            t.contentRevision === candidateRevision
        );
        if (!matchedTask) {
          reply.code(403);
          return {
            code: 'APPROVAL_REQUIRED',
            error:
              'Publishing via API token requires an unconsumed human-approved ReviewTask matching the exact SHA-256 post revision.'
          };
        }
        approvedPublishTaskId = matchedTask.id;
      }
      const preQuota = checkMonthlyPostQuota({
        owner: found.owner,
        blogId: existingPost.blogId,
        scheduledAt: normalizedScheduledAt ?? existingPost.scheduledAt,
        targetStatus: 'PUBLISHED',
        excludePostId: existingPost.id
      });
      if (!preQuota.allowed) {
        reply.code(403);
        return { error: preQuota.error };
      }
      // A custom-cover post whose earlier delivery predates cover-image tracking (on the post or on
      // a plain revision record, e.g. after a Trash restore) is held: the publisher ignores that
      // receipt and would send the destination again. Refuse before claiming or dispatching
      // anything, for browser sessions and tokens alike, on the exact content about to be sent.
      const holdCandidate: PlannerPost = {
        ...existingPost,
        text: typeof body.text === 'string' ? body.text.trim() : existingPost.text,
        firstComment: typeof body.firstComment === 'string' ? body.firstComment : existingPost.firstComment,
        networks: [...effectiveNetworks],
        media: effectiveMedia.map((m) => ({ ...m })),
        networkOverrides: nextOverridesPatch
      };
      // An unstamped receipt on the parent is tied to the saved content.
      if (hasOutboundCoverFields(holdCandidate.media) &&
          await computeLegacyPlannerContentRevision(holdCandidate) !== await computeLegacyPlannerContentRevision(existingPost)) {
        holdCandidate.deliveryResults = holdCandidate.deliveryResults?.filter((r) => r.contentRevision);
      }
      const legacyCoverHold = await resolveLegacyCoverPublishHold({
        plannerPosts: [...found.owner.workspace.plannerPosts, ...found.owner.workspace.deletedPosts],
        post: holdCandidate,
        expectedDestinationAccountIds: resolvePostDestinationAccountIds(targetBrand, effectiveNetworks)
      });
      if (legacyCoverHold) {
        reply.code(409);
        return { code: legacyCoverHold.code, error: legacyCoverHold.reason, networks: legacyCoverHold.networks };
      }
      claimToken = await repo.claimManualPostPublish({
        postId: existingPost.id,
        userId: found.owner.userId,
        blogId: existingPost.blogId,
        scheduledAt: normalizedScheduledAt ?? existingPost.scheduledAt,
        staleSeconds: 120
      });
      if (!claimToken) {
        reply.code(409);
        return { error: 'This post is already being published by another process.' };
      }
      try {
        // The hold above was evaluated before this request owned the publish claim. Re-read the
        // post, its brand and the receipt history (active and Trash) now that it does, and check
        // the exact publish candidate again: a matching unverified receipt committed in between
        // must stop the dispatch. Release the claim without calling any provider.
        const claimedOwner = await repo.getUserById(found.owner.userId);
        const claimedPost = claimedOwner?.workspace.plannerPosts.find(
          (p) => p.id === existingPost.id && p.blogId === existingPost.blogId
        );
        const claimedBrand = claimedOwner?.workspace.brands.find(
          (b) => b.blogId === existingPost.blogId && !b.deleted
        );
        const heldClaimToken = claimToken;
        const releaseClaimWithoutDispatch = async () => {
          const liveAt =
            claimedPost?.status === 'SCHEDULED' && claimedBrand
              ? zonedLocalToUtcIso(claimedPost.scheduledAt, claimedBrand.timezone || 'UTC')
              : null;
          await repo.finalizeScheduledPost(
            existingPost.id,
            heldClaimToken,
            liveAt ? 'SCHEDULED' : 'FAILED',
            liveAt ?? undefined
          );
        };
        if (!claimedOwner || !claimedPost || !claimedBrand) {
          await releaseClaimWithoutDispatch();
          claimToken = null;
          reply.code(409);
          return { error: 'This post changed while publishing was starting. Refresh the post and try again.' };
        }
        const claimedCandidate: PlannerPost = {
          ...holdCandidate,
          deliveryResults: claimedPost.deliveryResults?.map((d) => ({ ...d }))
        };
        if (hasOutboundCoverFields(claimedCandidate.media) &&
            await computeLegacyPlannerContentRevision(claimedCandidate) !== await computeLegacyPlannerContentRevision(claimedPost)) {
          claimedCandidate.deliveryResults = claimedCandidate.deliveryResults?.filter((r) => r.contentRevision);
        }
        const claimedHold = await resolveLegacyCoverPublishHold({
          plannerPosts: [...claimedOwner.workspace.plannerPosts, ...claimedOwner.workspace.deletedPosts],
          post: claimedCandidate,
          expectedDestinationAccountIds: resolvePostDestinationAccountIds(claimedBrand, effectiveNetworks)
        });
        if (claimedHold) {
          await releaseClaimWithoutDispatch();
          claimToken = null;
          reply.code(409);
          return { code: claimedHold.code, error: claimedHold.reason, networks: claimedHold.networks };
        }
        const publishBrand = found.owner.workspace.brands.find((b) => b.blogId === existingPost.blogId);
        prePublishBaseRevision = await computePlannerPostRevision(postToRevisionInput(existingPost, publishBrand));
        prePublishContentRevision = await computePlannerContentRevision(existingPost);
        const nextDraftText = typeof body.text === 'string' ? body.text.trim() : existingPost.text;
        const nextDraftFirstComment =
          typeof body.firstComment === 'string' ? body.firstComment : existingPost.firstComment;
        const nextDraftMedia = effectiveMedia.map((m) => ({ ...m }));
        dispatchedContentRevision = await computePlannerContentRevision({
          text: nextDraftText,
          firstComment: nextDraftFirstComment,
          media: nextDraftMedia,
          ...(nextOverridesPatch ? { networkOverrides: nextOverridesPatch } : {})
        });
        const editedOnPublish = dispatchedContentRevision !== prePublishContentRevision;
        // Never inherit prior PUBLISHED receipts onto newly edited copy! Preserve earlier
        // dispatched receipts on their own immutable revision record instead.
        const priorDeliveries = editedOnPublish
          ? confirmedDeliveries(existingPost) : [];
        if (priorDeliveries.length) {
          const oldShort = prePublishBaseRevision.slice(0, 8);
          archivedPriorRevisionPost = {
            ...existingPost,
            id: `${existingPost.id}-rev-${oldShort}`,
            networks: [...new Set(priorDeliveries.map((d) => d.network))],
            media: existingPost.media.map((m) => ({ ...m })),
            status: 'PUBLISHED',
            notes: `Earlier published revision (${oldShort}) preserved separately before retry edit.`,
            deliveryResults: priorDeliveries.map((d) => archiveReceiptForRevision(d, existingPost.media, prePublishContentRevision!))
          };
        }
        const draftPost: PlannerPost = {
          ...existingPost,
          text: nextDraftText,
          scheduledAt: normalizedScheduledAt ?? existingPost.scheduledAt,
          firstComment: nextDraftFirstComment,
          networks: [...effectiveNetworks],
          media: nextDraftMedia,
          ...(nextOverridesPatch ? { networkOverrides: nextOverridesPatch } : { networkOverrides: undefined }),
          deliveryResults: editedOnPublish
            ? undefined
            : existingPost.deliveryResults
              ? existingPost.deliveryResults.map((d) => ({ ...d }))
              : undefined
        };
        dispatchedPublishSnapshot = {
          ...draftPost,
          networks: [...draftPost.networks],
          media: draftPost.media.map((m) => ({ ...m }))
        };
        dispatchedPublishRevision = await computePlannerPostRevision(
          postToRevisionInput(dispatchedPublishSnapshot, publishBrand)
        );
        const expectedDestinationAccountIds = resolvePostDestinationAccountIds(publishBrand, draftPost.networks);
        const checkpointId = `${id}-rev-${dispatchedPublishRevision.slice(0, 8)}`;
        // Load receipts recorded for this exact dispatched revision even when editedOnPublish is
        // false, but reuse an archived receipt ONLY when its recorded dispatch accountId explicitly
        // matches the current destination account (never inferring the account from the revision).
        const checkpoint = found.owner.workspace.plannerPosts.find((post) => post.id === checkpointId);
        const matchesExpectedAccount = (r: PostDeliveryResult): boolean => {
          if (r.status !== 'PUBLISHED') return false;
          const expectedAcc = (expectedDestinationAccountIds?.[r.network] || '').trim();
          const recordedAcc = (r.accountId || '').trim();
          if (expectedAcc) {
            return Boolean(recordedAcc && recordedAcc === expectedAcc);
          }
          return !recordedAcc;
        };
        const matchingCheckpointReceipts = (checkpoint?.deliveryResults ?? []).filter(matchesExpectedAccount);
        // Require immutable dispatch checkpoint cover evidence before upgrading a pre-upgrade
        // legacy receipt on custom-cover posts (R4-M12).
        const trustedLegacyCoverNetworks = new Set<NetworkKey>();
        const verifiedLegacyCheckpointReceipts: PostDeliveryResult[] = [];
        if (hasOutboundCoverFields(draftPost.media)) {
          const legacyDigest = await computeLegacyPlannerContentRevision(draftPost);
          const candidateCheckpoints = found.owner.workspace.plannerPosts.filter(
            (p) => p.id.startsWith(`${id}-rev-`) && p.receiptCheckpoint === true
          );
          for (const cp of candidateCheckpoints) {
            if ((await computePlannerContentRevision(cp)) !== dispatchedContentRevision) continue;
            for (const r of cp.deliveryResults ?? []) {
              if (!matchesExpectedAccount(r)) continue;
              if (r.contentRevision === legacyDigest || r.contentRevision === dispatchedContentRevision) {
                trustedLegacyCoverNetworks.add(r.network);
                verifiedLegacyCheckpointReceipts.push(r);
              }
            }
          }
        }
        const combinedCheckpointReceipts = mergeDeliveryResults(
          matchingCheckpointReceipts,
          verifiedLegacyCheckpointReceipts
        );
        if (editedOnPublish) {
          draftPost.deliveryResults = combinedCheckpointReceipts.length ? combinedCheckpointReceipts : undefined;
        } else if (combinedCheckpointReceipts.length) {
          draftPost.deliveryResults = mergeDeliveryResults(
            draftPost.deliveryResults,
            combinedCheckpointReceipts
          );
        }

        const pubRes = await publishPostToConnectedNetworks({
          repo,
          env: req.env,
          workspace: found.owner.workspace,
          post: draftPost,
          claimToken,
          expectedDestinationAccountIds,
          requirePinnedDestinationAccounts: auth.authMethod === 'api_token',
          trustedLegacyCoverNetworks,
          onDestinationResult: async (partialResults) => {
            await runAtomicUserMutation(repo, found.owner.userId, async (fresh) => {
              const target = fresh.workspace.plannerPosts.find((p) => p.id === id);
              if (target) {
                const targetBrand = fresh.workspace.brands.find((b) => b.blogId === target.blogId);
                const liveRev = await computePlannerPostRevision(postToRevisionInput(target, targetBrand));
                if (editedOnPublish || liveRev !== prePublishBaseRevision) {
                  const checkpoint = fresh.workspace.plannerPosts.find((p) => p.id === checkpointId);
                  if (checkpoint) {
                    checkpoint.deliveryResults = mergeDeliveryResults(checkpoint.deliveryResults, partialResults);
                  } else {
                    fresh.workspace.plannerPosts.push({
                      ...draftPost,
                      id: checkpointId,
                      status: 'FAILED',
                      receiptCheckpoint: true,
                      deliveryResults: partialResults
                    });
                  }
                  return { save: true, value: true };
                }
                target.deliveryResults = mergeDeliveryResults(target.deliveryResults, partialResults);
                return { save: true, value: true };
              }
              const trashed = fresh.workspace.deletedPosts.find((p) => p.id === id);
              if (trashed) {
                trashed.deliveryResults = mergeDeliveryResults(trashed.deliveryResults, partialResults);
                return { save: true, value: true };
              }
              return { save: false, value: false };
            });
          }
        });
        publishedNow = true;
        publishStatus = draftPost.status;
        publishNotes = draftPost.notes;
        publishDeliveryResults = pubRes.deliveryResults;
      } catch (err) {
        if (err instanceof PublishClaimLostError) {
          reply.code(409);
          return {
            error: 'Publishing lock expired while dispatching. Refresh the post to verify delivery status before retrying.'
          };
        }
        await repo.finalizeScheduledPost(existingPost.id, claimToken!, 'FAILED');
        throw err;
      }
    }

    let updated: {
      user: typeof found.owner;
      value:
        | {
            status: 200;
            post: PlannerPost;
            publishedRevisionPost?: PlannerPost;
            rescheduleAtIso?: string | null;
          }
        | { status: 403; error: string }
        | null;
    } | null = null;
    let finalRescheduleAtIso: string | null = null;
    let finalClaimStatus: 'PUBLISHED' | 'FAILED' = publishStatus === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED';
    try {
      updated = await runAtomicUserMutation(
        repo,
        found.owner.userId,
        async (fresh) => {
          const post = fresh.workspace.plannerPosts.find((p) => p.id === id);
          if (!post) {
            // If manual publish succeeded while the post was concurrently moved to trash,
            // NEVER drop the accepted receipt! Record it on the trashed item + revision history.
            if (publishedNow && publishStatus && dispatchedPublishSnapshot && dispatchedPublishRevision) {
              const revShort = dispatchedPublishRevision.slice(0, 8);
              const receiptPostId = `${id}-rev-${revShort}`;
              const trashed = fresh.workspace.deletedPosts.find((p) => p.id === id);
              if (trashed) {
                trashed.deliveryResults = mergeDeliveryResults(
                  trashed.deliveryResults,
                  publishDeliveryResults ?? []
                );
                const trashedContentRev = await computePlannerContentRevision(trashed);
                if (trashedContentRev === dispatchedContentRevision) {
                  trashed.status = publishStatus;
                  trashed.notes = publishNotes || trashed.notes;
                }
              }
              const revPost: PlannerPost = {
                ...dispatchedPublishSnapshot,
                id: receiptPostId,
                status: publishStatus,
                notes: `Published revision (${revShort}) recorded after post was moved to trash: ${publishNotes || ''}`,
                deliveryResults: mergeDeliveryResults(
                  dispatchedPublishSnapshot.deliveryResults,
                  publishDeliveryResults ?? []
                )
              };
              const existingRevIdx = fresh.workspace.plannerPosts.findIndex((p) => p.id === receiptPostId);
              if (existingRevIdx >= 0) fresh.workspace.plannerPosts[existingRevIdx] = revPost;
              else fresh.workspace.plannerPosts.push(revPost);

              recordPublishedDeliveries(fresh.workspace, {
                blogId: dispatchedPublishSnapshot.blogId,
                plannerPostId: id,
                rowIdStem: `tp-${id}-${revShort}`,
                text: dispatchedPublishSnapshot.text,
                media: dispatchedPublishSnapshot.media,
                deliveries: publishDeliveryResults ?? [],
                fallbackIso: new Date().toISOString()
              });
              if (
                approvedPublishTaskId &&
                (publishStatus === 'PUBLISHED' ||
                  (publishDeliveryResults ?? []).some((d) => d.status === 'PUBLISHED'))
              ) {
                const approvedTask = fresh.workspace.reviewTasks.find((t) => t.id === approvedPublishTaskId);
                if (approvedTask && !approvedTask.consumedAt) {
                  approvedTask.consumedAt = new Date().toISOString();
                  approvedTask.executionDetail = publishNotes || 'Published via approved API token request.';
                }
              }
              return {
                save: true,
                value: {
                  status: 200 as const,
                  post: trashed ?? revPost,
                  publishedRevisionPost: revPost
                }
              };
            }
            return { save: false, value: null };
          }
          const postBrand = fresh.workspace.brands.find((b) => b.blogId === post.blogId);
          const prevRevision = await computePlannerPostRevision(postToRevisionInput(post, postBrand));
          const prevContentRevision = await computePlannerContentRevision(post);
          const preEditSnapshot: PlannerPost = {
            ...post,
            networks: [...post.networks],
            media: post.media.map((m) => ({ ...m })),
            deliveryResults: post.deliveryResults ? post.deliveryResults.map((d) => ({ ...d })) : undefined
          };

          // If manual publish ran while another editor concurrently edited the post, preserve
          // the newer edited draft/reschedule intact and store the published receipt on its own revision record!
          if (
            publishedNow &&
            publishStatus &&
            dispatchedPublishSnapshot &&
            dispatchedPublishRevision &&
            prePublishBaseRevision &&
            prevRevision !== prePublishBaseRevision
          ) {
            const revShort = dispatchedPublishRevision.slice(0, 8);
            const receiptPostId = `${post.id}-rev-${revShort}`;
            const mergedRevReceipts = mergeDeliveryResults(
              dispatchedPublishSnapshot.deliveryResults,
              publishDeliveryResults ?? []
            );
            const revPost: PlannerPost = {
              ...dispatchedPublishSnapshot,
              id: receiptPostId,
              status: publishStatus,
              notes: `Published earlier revision (${revShort}) while a newer draft edit was saved: ${publishNotes || ''}`,
              deliveryResults: mergedRevReceipts
            };
            const existingRevIdx = fresh.workspace.plannerPosts.findIndex((p) => p.id === receiptPostId);
            if (existingRevIdx >= 0) fresh.workspace.plannerPosts[existingRevIdx] = revPost;
            else fresh.workspace.plannerPosts.push(revPost);

            post.notes = `Earlier revision (${revShort}) was ${publishStatus.toLowerCase()} during edit; this newer draft remains ${post.status}.`;
            let rescheduleAtIso: string | null = null;
            if (post.status === 'SCHEDULED') {
              const liveBrand = fresh.workspace.brands.find((b) => b.blogId === post.blogId && !b.deleted);
              if (liveBrand) {
                rescheduleAtIso =
                  zonedLocalToUtcIso(post.scheduledAt, liveBrand.timezone || 'UTC') || post.scheduledAt;
              }
            }
            recordPublishedDeliveries(fresh.workspace, {
              blogId: dispatchedPublishSnapshot.blogId,
              plannerPostId: post.id,
              rowIdStem: `tp-${post.id}-${revShort}`,
              text: dispatchedPublishSnapshot.text,
              media: dispatchedPublishSnapshot.media,
              deliveries: publishDeliveryResults ?? [],
              fallbackIso: new Date().toISOString()
            });
            if (
              approvedPublishTaskId &&
              (publishStatus === 'PUBLISHED' ||
                (publishDeliveryResults ?? []).some((d) => d.status === 'PUBLISHED'))
            ) {
              const approvedTask = fresh.workspace.reviewTasks.find((t) => t.id === approvedPublishTaskId);
              if (approvedTask && !approvedTask.consumedAt) {
                approvedTask.consumedAt = new Date().toISOString();
                approvedTask.executionDetail = publishNotes || 'Published via approved API token request.';
              }
            }
            return {
              save: true,
              value: { status: 200 as const, post, publishedRevisionPost: revPost, rescheduleAtIso }
            };
          }

          const nextScheduledAt = normalizedScheduledAt ?? post.scheduledAt;
          const nextStatus: PlannerPost['status'] =
            publishedNow && publishStatus
              ? publishStatus
              : typeof body.status === 'string' && body.status !== 'PUBLISHED'
                ? body.status
                : post.status;
          // A token request for SCHEDULED that will be held as DRAFT below must not be rejected by the
          // scheduled-post quota: evaluate quota against the status that will actually be stored.
          let tokenHoldExpected = false;
          if (!publishedNow && auth.authMethod === 'api_token' && nextStatus === 'SCHEDULED') {
            const candidateRevision = await computePlannerPostRevision(
              postToRevisionInput(
                {
                  ...post,
                  text: typeof body.text === 'string' ? body.text.trim() : post.text,
                  scheduledAt: nextScheduledAt,
                  firstComment: typeof body.firstComment === 'string' ? body.firstComment : post.firstComment,
                  networks: Array.isArray(body.networks) && body.networks.length ? body.networks : post.networks,
                  media: Array.isArray(body.media) ? body.media : post.media,
                  networkOverrides: hasOverridesPatch ? nextOverridesPatch : post.networkOverrides
                },
                postBrand
              )
            );
            tokenHoldExpected =
              (post.status !== 'SCHEDULED' || candidateRevision !== prevRevision) &&
              post.approvedRevision !== candidateRevision;
          }
          const quotaStatus: PlannerPost['status'] = tokenHoldExpected ? 'DRAFT' : nextStatus;
          if (!publishedNow && quotaStatus !== 'DRAFT') {
            const quotaCheck = checkMonthlyPostQuota({
              owner: fresh,
              blogId: post.blogId,
              scheduledAt: nextScheduledAt,
              targetStatus: quotaStatus,
              excludePostId: post.id
            });
            if (!quotaCheck.allowed) {
              return { save: false, value: { status: 403 as const, error: quotaCheck.error } };
            }
          }
          if (typeof body.text === 'string') post.text = body.text.trim();
          if (normalizedScheduledAt !== undefined) post.scheduledAt = normalizedScheduledAt;
          if (typeof body.firstComment === 'string') post.firstComment = body.firstComment;
          if (Array.isArray(body.networks) && body.networks.length) post.networks = body.networks;
          if (Array.isArray(body.media)) post.media = body.media;
          if (hasOverridesPatch) {
            if (nextOverridesPatch) post.networkOverrides = nextOverridesPatch;
            else delete post.networkOverrides;
          }
          const nextRevision = await computePlannerPostRevision(postToRevisionInput(post, postBrand));
          const nextContentRevision = await computePlannerContentRevision(post);
          const contentChanged = nextRevision !== prevRevision;
          let heldForApproval = false;
          const outboundPayloadChanged = nextContentRevision !== prevContentRevision;
          if (publishedNow && dispatchedPublishRevision && contentChanged) {
            const checkpointId = `${id}-rev-${dispatchedPublishRevision.slice(0, 8)}`;
            fresh.workspace.plannerPosts = fresh.workspace.plannerPosts.filter((item) => item.id !== checkpointId);
          }

          // If a partially published post's outbound copy/media/firstComment changed, move its
          // earlier PUBLISHED receipts to a separate historical revision record and clear deliveryResults
          // on the edited post so retries never claim PUBLISHED for copy that was never sent!
          const priorDeliveries = outboundPayloadChanged
            ? confirmedDeliveries(preEditSnapshot) : [];
          if (priorDeliveries.length) {
            const oldShort = prevRevision.slice(0, 8);
            const oldRevId = `${post.id}-rev-${oldShort}`;
            const oldRevRecord: PlannerPost = {
              ...preEditSnapshot,
              id: oldRevId,
              networks: [...new Set(priorDeliveries.map((d) => d.network))],
              status: 'PUBLISHED',
              notes: `Earlier published revision (${oldShort}) preserved separately after post edit.`,
              deliveryResults: priorDeliveries.map((d) => archiveReceiptForRevision(d, preEditSnapshot.media, prevContentRevision))
            };
            const existingOldIdx = fresh.workspace.plannerPosts.findIndex((p) => p.id === oldRevId);
            if (existingOldIdx >= 0) fresh.workspace.plannerPosts[existingOldIdx] = oldRevRecord;
            else fresh.workspace.plannerPosts.push(oldRevRecord);
            post.deliveryResults = undefined;
          } else if (archivedPriorRevisionPost) {
            const existingOldIdx = fresh.workspace.plannerPosts.findIndex(
              (p) => p.id === archivedPriorRevisionPost!.id
            );
            if (existingOldIdx >= 0) fresh.workspace.plannerPosts[existingOldIdx] = archivedPriorRevisionPost;
            else fresh.workspace.plannerPosts.push(archivedPriorRevisionPost);
            post.deliveryResults = undefined;
          }

          let hadApprovedTask = false;
          if (contentChanged) {
            for (const task of fresh.workspace.reviewTasks) {
              if (task.postId !== post.id || task.blogId !== post.blogId) continue;
              if (task.status === 'PENDING' && task.contentRevision !== nextRevision) {
                task.stale = true;
                task.staleReason =
                  'Post content, media, destinations, or schedule changed after review was requested.';
              } else if (task.status === 'APPROVED' && task.contentRevision !== nextRevision) {
                task.stale = true;
                task.staleReason = 'Post was edited after approval; previous approval was invalidated.';
                hadApprovedTask = true;
              }
            }
            if (hadApprovedTask || (post.approvedRevision && post.approvedRevision !== nextRevision)) {
              delete post.approvedRevision;
            }
          }
          if (publishedNow && publishStatus) {
            post.status = publishStatus;
            post.notes = publishNotes || post.notes;
            post.deliveryResults = outboundPayloadChanged
              ? (publishDeliveryResults ?? []).map((r) => ({ ...r }))
              : mergeDeliveryResults(post.deliveryResults, publishDeliveryResults ?? []);
            recordPublishedDeliveries(fresh.workspace, {
              blogId: post.blogId,
              plannerPostId: post.id,
              rowIdStem: `tp-${post.id}`,
              text: post.text,
              media: post.media,
              deliveries: publishDeliveryResults ?? [],
              fallbackIso: new Date().toISOString()
            });
            if (
              approvedPublishTaskId &&
              (publishStatus === 'PUBLISHED' ||
                (publishDeliveryResults ?? []).some((d) => d.status === 'PUBLISHED'))
            ) {
              const approvedTask = fresh.workspace.reviewTasks.find((t) => t.id === approvedPublishTaskId);
              if (approvedTask && !approvedTask.consumedAt) {
                approvedTask.consumedAt = new Date().toISOString();
                approvedTask.executionDetail = publishNotes || 'Published via approved API token request.';
              }
            }
          } else {
            if (typeof body.status === 'string' && body.status !== 'PUBLISHED') {
              post.status = body.status;
            }
            // Apply review invalidation AFTER explicit status updates so editing content alongside
            // status: 'SCHEDULED' can never bypass invalidated approval!
            if (contentChanged && hadApprovedTask && post.status === 'SCHEDULED') {
              post.status = 'DRAFT';
              post.notes = 'Returned to DRAFT because content changed after approval; re-approval required.';
              if (auth.authMethod === 'api_token') {
                heldForApproval = true;
              }
            }
            // An API token / AI agent can never put a post into the scheduler queue, or change one that
            // is already queued, unless a human session approved exactly this revision.
            if (
              auth.authMethod === 'api_token' &&
              post.status === 'SCHEDULED' &&
              (preEditSnapshot.status !== 'SCHEDULED' || contentChanged) &&
              post.approvedRevision !== nextRevision
            ) {
              post.status = 'DRAFT';
              post.notes = TOKEN_SCHEDULE_HOLD_NOTE;
              heldForApproval = true;
            }
            if (contentChanged || post.status !== preEditSnapshot.status) {
              post.lastEditedVia = auth.authMethod;
            }
          }
          return { save: true, value: { status: 200 as const, post, heldForApproval } };
        },
        { initialUser: publishedNow ? undefined : found.owner }
      );
      if (updated?.value?.status === 200) {
        if (publishedNow && updated.value.post.status === 'SCHEDULED' && !updated.value.rescheduleAtIso) {
          finalRescheduleAtIso = publishDeliveryResults?.map(r => r.retryAt || '').filter(Boolean).sort()[0] || null;
        } else if (updated.value.rescheduleAtIso) {
          finalRescheduleAtIso = updated.value.rescheduleAtIso;
        } else {
          // Finalize scheduled_posts using the retained post's actual state so archiving an
          // earlier revision onto revPost never leaves a retained DRAFT permanently terminal.
          finalClaimStatus = updated.value.post.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED';
        }
      }
    } finally {
      if (claimToken) {
        if (finalRescheduleAtIso) {
          await repo.finalizeScheduledPost(
            existingPost.id,
            claimToken,
            'SCHEDULED',
            finalRescheduleAtIso
          );
        } else {
          await repo.finalizeScheduledPost(
            existingPost.id,
            claimToken,
            finalClaimStatus
          );
        }
      }
    }
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Scheduled post not found.' };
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

  app.delete('/api/v2/planner/posts/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.plannerPosts.find((p) => p.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Scheduled post not found.' : found.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const idx = fresh.workspace.plannerPosts.findIndex((p) => p.id === id);
        if (idx === -1) return { save: false, value: false };
        const [removed] = fresh.workspace.plannerPosts.splice(idx, 1);
        fresh.workspace.deletedPosts.unshift({ ...removed, deletedAt: new Date().toISOString() });
        return { save: true, value: true };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Scheduled post not found.' };
    }
    return { ok: true };
  });

  app.get('/api/v2/planner/best-times', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string; network?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const network = q.network || 'instagram';
    return {
      data: {
        network,
        days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        matrix: computeBestTimesMatrix(access.owner.workspace, access.brand.blogId, network)
      }
    };
  });

  app.get('/api/v2/planner/autolists', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: access.owner.workspace.autolists.filter((a) => a.blogId === access.brand.blogId) };
  });

  app.post('/api/v2/planner/autolists', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const body = (req.body ?? {}) as Partial<AutoList> & {
      entries?: Array<{ text?: string; firstComment?: string; media?: Array<{ url: string; type: 'IMAGE' | 'VIDEO' }> }>;
    };
    if (!body.name?.trim()) {
      reply.code(400);
      return { error: 'AutoList name is required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const scheduleRule = body.scheduleRule?.trim() || 'Every Wednesday at 10:00';
    const entries: AutoListEntry[] = Array.isArray(body.entries)
      ? body.entries
          .filter((e) => typeof e?.text === 'string' && e.text.trim().length > 0)
          .map((e) => ({
            id: randomToken('ale', 4),
            text: e.text!.trim(),
            firstComment: typeof e.firstComment === 'string' ? e.firstComment.trim() : '',
            media: Array.isArray(e.media) ? e.media : [],
            ...(auth.authMethod === 'api_token' ? { addedVia: 'api_token' as const } : {})
          }))
      : [];
    const active = body.active !== false;
    const nextRunAt =
      typeof body.nextRunAt === 'string' && Number.isFinite(Date.parse(body.nextRunAt))
        ? new Date(body.nextRunAt).toISOString()
        : computeNextAutoListRunIso(scheduleRule, access.brand.timezone || 'UTC');

    const item: AutoList = {
      id: randomToken('al', 16),
      blogId: access.brand.blogId,
      name: body.name.trim(),
      active,
      networks: body.networks?.length ? body.networks : ['instagram'],
      scheduleRule,
      postsCount: entries.length,
      entries,
      cursor: 0,
      nextRunAt,
      lastRunAt: null,
      lastEditedVia: auth.authMethod
    };
    access.owner.workspace.autolists.unshift(item);
    await repo.saveUser(access.owner);
    return { data: item };
  });

  app.patch('/api/v2/planner/autolists/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<AutoList>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.autolists.find((a) => a.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'AutoList not found.' : found.error };
    }
    const item = found.item;
    const brand = found.owner.workspace.brands.find((b) => b.blogId === item.blogId);
    if (typeof body.active === 'boolean') item.active = body.active;
    if (typeof body.name === 'string' && body.name.trim()) item.name = body.name.trim();
    if (typeof body.scheduleRule === 'string' && body.scheduleRule.trim()) {
      item.scheduleRule = body.scheduleRule.trim();
      item.nextRunAt = computeNextAutoListRunIso(item.scheduleRule, brand?.timezone || 'UTC');
    }
    if (Array.isArray(body.networks) && body.networks.length > 0) {
      item.networks = body.networks;
    }
    if (typeof body.nextRunAt === 'string' && Number.isFinite(Date.parse(body.nextRunAt))) {
      item.nextRunAt = new Date(body.nextRunAt).toISOString();
    } else if (item.active && !item.nextRunAt) {
      item.nextRunAt = computeNextAutoListRunIso(item.scheduleRule, brand?.timezone || 'UTC');
    }
    if (Array.isArray(body.entries)) {
      // Replacement path. Entries submitted by an API token are always marked. Entries submitted by a
      // browser session carry the content that person's client is showing, so they are stored unmarked.
      item.entries = body.entries
        .filter((e) => typeof e?.text === 'string' && e.text.trim().length > 0)
        .map((e) => ({
          id: e.id || randomToken('ale', 4),
          text: e.text.trim(),
          firstComment: typeof e.firstComment === 'string' ? e.firstComment.trim() : '',
          media: Array.isArray(e.media) ? e.media : [],
          ...(auth.authMethod === 'api_token' ? { addedVia: 'api_token' as const } : {})
        }));
      item.postsCount = item.entries.length;
    }
    // Posts enqueued from a list last reconfigured by an API token are held as DRAFT by the scheduler.
    // A browser save clears this list-level hold only. Entries a token wrote and this request did not
    // resubmit keep `addedVia` until a person approves them (POST .../entries/:entryId/approve).
    item.lastEditedVia = auth.authMethod;
    await repo.saveUser(found.owner);
    return { data: item };
  });

  app.post('/api/v2/planner/autolists/:id/entries', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      text?: string;
      firstComment?: string;
      media?: Array<{ url: string; type: 'IMAGE' | 'VIDEO' }>;
    };
    if (!body.text?.trim()) {
      reply.code(400);
      return { error: 'Queue post caption text is required.' };
    }
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.autolists.find((a) => a.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'AutoList not found.' : found.error };
    }
    const item = found.item;
    if (!Array.isArray(item.entries)) item.entries = [];
    const entry: AutoListEntry = {
      id: randomToken('ale', 4),
      text: body.text.trim(),
      firstComment: body.firstComment?.trim() || '',
      media: Array.isArray(body.media) ? body.media : [],
      ...(auth.authMethod === 'api_token' ? { addedVia: 'api_token' as const } : {})
    };
    item.entries.push(entry);
    item.postsCount = item.entries.length;
    if (!item.nextRunAt) {
      const brand = found.owner.workspace.brands.find((b) => b.blogId === item.blogId);
      item.nextRunAt = computeNextAutoListRunIso(item.scheduleRule, brand?.timezone || 'UTC');
    }
    await repo.saveUser(found.owner);
    return { data: item, entry };
  });

  // Human approval of one AutoList entry written by an API token / AI agent. The client sends the
  // entry content it is displaying; the marker is cleared only if that still matches what is stored,
  // so a token cannot swap the content between the person reading it and approving it.
  app.post('/api/v2/planner/autolists/:id/entries/:entryId/approve', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Approving AutoList entries requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const { id, entryId } = req.params as { id: string; entryId: string };
    const body = (req.body ?? {}) as {
      text?: string;
      firstComment?: string;
      media?: unknown[];
    };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.autolists.find((a) => a.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'AutoList not found.' : found.error };
    }
    const item = found.item;
    const entry = (item.entries ?? []).find((e) => e.id === entryId);
    if (!entry) {
      reply.code(404);
      return { error: 'AutoList entry not found.' };
    }
    if (autoListEntrySnapshot(body) !== autoListEntrySnapshot(entry)) {
      reply.code(409);
      return {
        code: 'ENTRY_CHANGED',
        error: 'This queued post changed since it was loaded. Reload the AutoList and review it again.'
      };
    }
    delete entry.addedVia;
    await repo.saveUser(found.owner);
    return { data: item, entry };
  });

  app.delete('/api/v2/planner/autolists/:id/entries/:entryId', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id, entryId } = req.params as { id: string; entryId: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.autolists.find((a) => a.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'AutoList not found.' : found.error };
    }
    const item = found.item;
    item.entries = (item.entries ?? []).filter((e) => e.id !== entryId);
    item.postsCount = item.entries.length;
    await repo.saveUser(found.owner);
    return { data: item };
  });

  // ==========================================
  // SmartLinks (Global Cross-Device Public Resolution)
  // ==========================================
  // Keep historical workspace totals as a baseline. New measurements live outside
  // workspace revisions and follow server-issued button generations across edits.
  async function measuredLink(userId: number, link: SmartLink, increment?: string): Promise<SmartLink> {
    const counts = await repo.smartLinkCounts(userId, link.id, increment);
    const views = link.views + (counts.get('views') ?? 0);
    counts.delete('views');
    const buttons = link.buttons.map(button => {
      const metric = button.counterId || 'legacy:' + button.id;
      const clicks = button.clicks + (counts.get(metric) ?? 0);
      counts.delete(metric);
      return { ...button, clicks };
    });
    let retiredClicks = link.retiredClicks ?? 0;
    for (const total of counts.values()) retiredClicks += total;
    return { ...link, buttons, views, retiredClicks };
  }

  app.get('/api/v2/smart-links/links/lite', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: await Promise.all(access.owner.workspace.smartLinks
      .filter((s) => s.blogId === access.brand.blogId)
      .map(link => measuredLink(access.owner.userId, link))) };
  });

  app.get('/api/v2/smart-links/links/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(repo, user, (owner) => {
      const hit = owner.workspace.smartLinks.find((s) => s.id === id);
      return hit ? { item: hit, blogId: hit.blogId } : null;
    });
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'SmartLink not found.' : found.error };
    }
    return { data: await measuredLink(found.owner.userId, found.item) };
  });

  const SMARTLINK_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  const normalizeSmartLinkSlug = (raw: string): string =>
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64);

  const validateSmartLinkThemePatch = (
    rawTheme: unknown,
    currentTheme?: SmartLink['theme']
  ): { ok: true; patch: Partial<SmartLink['theme']> } | { ok: false; error: string } => {
    if (!rawTheme || typeof rawTheme !== 'object' || Array.isArray(rawTheme)) {
      return { ok: false, error: 'theme must be an object with valid hex color strings.' };
    }
    const rec = rawTheme as Record<string, unknown>;
    const allowedKeys: Array<keyof SmartLink['theme']> = [
      'backgroundColor',
      'buttonColor',
      'buttonTextColor'
    ];
    const patch: Partial<SmartLink['theme']> = {};
    for (const key of Object.keys(rec)) {
      if (!allowedKeys.includes(key as keyof SmartLink['theme'])) {
        return { ok: false, error: `Unsupported SmartLink theme property "${key}".` };
      }
      const typedKey = key as keyof SmartLink['theme'];
      const val = rec[key];
      if (typeof val !== 'string') {
        return { ok: false, error: `SmartLink theme.${key} must be a valid hex color (e.g. #ffffff).` };
      }
      const trimmed = val.trim();
      const storedVal = currentTheme ? currentTheme[typedKey] : undefined;
      const unchangedLegacy =
        typeof storedVal === 'string' && (val === storedVal || trimmed === storedVal.trim());
      if (!SMARTLINK_HEX_COLOR_RE.test(trimmed)) {
        if (unchangedLegacy) {
          // Accept an unchanged stored legacy color for round-trip edits, but omit it from the
          // write patch so concurrent edits to a valid hex color are never overwritten on retry.
          continue;
        }
        return { ok: false, error: `SmartLink theme.${key} must be a valid hex color (e.g. #ffffff).` };
      }
      patch[typedKey] = trimmed;
    }
    return { ok: true, patch };
  };

  app.post('/api/v2/smart-links/links', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { blogId?: number; title?: string; slug?: string };
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const slug = normalizeSmartLinkSlug(body.slug || `brand-${blogId}`);

    if (!slug || slug.length < 2) {
      reply.code(400);
      return { error: 'SmartLink slug must contain at least 2 characters.' };
    }

    const existingGlobal = await repo.getPublicSmartLinkOwner(slug);
    if (existingGlobal) {
      reply.code(409);
      return { error: `The public URL /bio/${slug} is already taken. Choose another slug.` };
    }

    const created: SmartLink = {
      id: randomToken('sl', 4),
      blogId,
      slug,
      title: body.title?.trim() || 'Official Links',
      description: 'Official links and latest resources.',
      theme: {
        backgroundColor: '#ffffff',
        buttonColor: '#17191c',
        buttonTextColor: '#ffffff'
      },
      buttons: [],
      views: 0
    };
    access.owner.workspace.smartLinks.push(created);
    await repo.saveUser(access.owner);

    const verifiedOwner = await repo.getPublicSmartLinkOwner(slug);
    if (!verifiedOwner || verifiedOwner.userId !== access.owner.userId || verifiedOwner.linkId !== created.id) {
      access.owner.workspace.smartLinks = access.owner.workspace.smartLinks.filter((s) => s.id !== created.id);
      await repo.saveUser(access.owner);
      reply.code(409);
      return { error: `The public URL /bio/${slug} is already taken. Choose another slug.` };
    }
    return { data: created };
  });

  app.put('/api/v2/smart-links/links/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<SmartLink>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.smartLinks.find((s) => s.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'SmartLink not found.' : found.error };
    }
    const current = found.item;

    // Validate the whole edit before touching the stored link, so a rejected edit changes nothing.
    let nextSlug: string | null = null;
    if (typeof body.slug === 'string' && body.slug.trim()) {
      const submittedRaw = body.slug.trim().toLowerCase();
      if (submittedRaw !== current.slug) {
        const cleaned = normalizeSmartLinkSlug(body.slug);
        if (!cleaned || cleaned.length < 2) {
          reply.code(400);
          return { error: 'SmartLink slug must contain at least 2 characters.' };
        }
        if (cleaned !== current.slug) {
          const conflict = await repo.getPublicSmartLinkOwner(cleaned);
          if (conflict && conflict.linkId !== current.id) {
            reply.code(409);
            return { error: `The public URL /bio/${cleaned} is already taken.` };
          }
          nextSlug = cleaned;
        }
      }
    }

    let nextThemePatch: Partial<SmartLink['theme']> | null = null;
    if (body.theme !== undefined) {
      const checkedTheme = validateSmartLinkThemePatch(body.theme, current.theme);
      if (!checkedTheme.ok) {
        reply.code(400);
        return { error: checkedTheme.error };
      }
      nextThemePatch = checkedTheme.patch;
    }

    // Only button configuration is accepted. Click counters are measurements owned by the server:
    // whatever the browser's (possibly stale) copy says about `clicks` or `views` is ignored (#131).
    let nextButtons: Array<{ id: string; label: string; url: string; active: boolean }> | null = null;
    if (Array.isArray(body.buttons)) {
      nextButtons = [];
      const seenIds = new Set<string>();
      for (const b of body.buttons) {
        const cleanUrl = sanitizeExternalUrl(String(b.url || ''));
        if (!cleanUrl) {
          reply.code(400);
          return {
            error: `Invalid button URL for "${String(b.label || 'button')}". Only http://, https://, mailto:, and tel: links are permitted.`
          };
        }
        const buttonId = String(b.id || randomToken('btn', 4));
        if (seenIds.has(buttonId)) {
          reply.code(400);
          return { error: `Duplicate button id "${buttonId}". Each button needs its own id.` };
        }
        seenIds.add(buttonId);
        nextButtons.push({
          id: buttonId,
          label: String(b.label || 'Link').trim().slice(0, 80),
          url: cleanUrl,
          active: b.active !== false
        });
      }
    }

    // Counters are merged inside the optimistic mutation from the freshly loaded link, so a click
    // recorded between the editor opening and this save (or during a retry) is never overwritten.
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (owner) => {
        const link = owner.workspace.smartLinks.find((s) => s.id === id);
        if (!link) return { save: false, value: null };
        if (nextSlug) link.slug = nextSlug;
        if (typeof body.title === 'string') link.title = body.title.trim();
        if (typeof body.description === 'string') link.description = body.description.trim();
        if (nextThemePatch) link.theme = { ...link.theme, ...nextThemePatch };
        if (nextButtons) {
          const storedClicks = new Map(link.buttons.map((b) => [b.id, Math.max(0, Number(b.clicks) || 0)]));
          const keptIds = new Set(nextButtons.map((b) => b.id));
          // A retired button's clicks stay in the link total: their events remain in Web analytics.
          let retired = Math.max(0, Number(link.retiredClicks) || 0);
          for (const [buttonId, clicks] of storedClicks) {
            if (!keptIds.has(buttonId)) retired += clicks;
          }
          const generations = new Map(link.buttons.map(b => [b.id, b.counterId || 'legacy:' + b.id]));
          link.buttons = nextButtons.map(b => ({
            ...b, clicks: storedClicks.get(b.id) ?? 0, counterId: generations.get(b.id) ?? randomToken('counter', 16)
          }));
          if (retired > 0) link.retiredClicks = retired;
        }
        return { save: true, value: { ...link, buttons: link.buttons.map((b) => ({ ...b })) } };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'SmartLink not found.' };
    }
    return { data: await measuredLink(found.owner.userId, updated.value) };
  });

  app.get('/api/v2/public/smart-links/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const cleanSlug = slug.trim().toLowerCase();
    const ownerRef = await repo.getPublicSmartLinkOwner(cleanSlug);
    if (!ownerRef) {
      reply.code(404);
      return { error: 'Public SmartLink profile not found.' };
    }

    const bot = isAutomatedClient({ userAgent: req.headers?.['user-agent'] });
    const limited = await enforceRateLimit({
      repo, reply, bucketKey: 'rl:smart:' + getClientIp(req) + ':' + ownerRef.linkId,
      maxHits: 60, windowSeconds: 60, message: 'Too many SmartLink requests.'
    });
    if (limited) return limited;
    const owner = await repo.getUserById(ownerRef.userId, { chunks: 'none' });
    const link = owner?.workspace.smartLinks.find(s => s.id === ownerRef.linkId && s.slug === slug.trim().toLowerCase());
    if (!link) {
      reply.code(404);
      return { error: 'SmartLink not found.' };
    }
    const measured = await measuredLink(ownerRef.userId, link, bot ? undefined : 'views');
    // One stable visitor + session identity for this view and its later click, with the landing
    // UTM tags and navigation referrer the page reports (#132).
    const tracking = resolvePublicPageTracking({
      bmCookie: getCookieValue(req, '_bm'),
      input: (req.query ?? {}) as Record<string, unknown>,
      pagePath: `/bio/${measured.slug}`
    });
    if (!bot && ownerRef.blogId) {
      await recordBrandWebEvent({
        repo,
        blogId: ownerRef.blogId,
        visitorId: tracking.visitorId,
        sessionId: tracking.sessionId,
        eventType: 'pageview',
        eventName: 'smartlink_view',
        path: `/bio/${measured.slug}`,
        utmSource: tracking.utmSource,
        utmMedium: tracking.utmMedium,
        referrer: tracking.referrer,
        countryCode: req.countryCode || req.headers?.['cf-ipcountry'] || null
      });
    }
    const publicSmartLink = {
      id: measured.id,
      slug: measured.slug,
      title: measured.title,
      description: measured.description,
      theme: {
        backgroundColor:
          typeof measured.theme?.backgroundColor === 'string' ? measured.theme.backgroundColor : '#ffffff',
        buttonColor:
          typeof measured.theme?.buttonColor === 'string' ? measured.theme.buttonColor : '#17191c',
        buttonTextColor:
          typeof measured.theme?.buttonTextColor === 'string' ? measured.theme.buttonTextColor : '#ffffff'
      },
      views: measured.views,
      buttons: measured.buttons
        .filter((b) => b.active)
        .map((b) => ({
          id: b.id,
          label: b.label,
          url: b.url,
          active: true
        }))
    };
    return {
      data: publicSmartLink,
      tracking: { visitorId: tracking.visitorId, sessionId: tracking.sessionId }
    };
  });

  app.post('/api/v2/public/smart-links/:slug/click', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const body = (req.body ?? {}) as { buttonId?: string } & Record<string, unknown>;
    const ownerRef = await repo.getPublicSmartLinkOwner(slug.trim().toLowerCase());
    if (!ownerRef) {
      reply.code(404);
      return { error: 'SmartLink not found.' };
    }

    const bot = isAutomatedClient({ userAgent: req.headers?.['user-agent'] });
    const limited = await enforceRateLimit({
      repo, reply, bucketKey: 'rl:smart:' + getClientIp(req) + ':' + ownerRef.linkId,
      maxHits: 60, windowSeconds: 60, message: 'Too many SmartLink requests.'
    });
    if (limited) return limited;
    const owner = await repo.getUserById(ownerRef.userId, { chunks: 'none' });
    const link = owner?.workspace.smartLinks.find(s => s.id === ownerRef.linkId && s.slug === slug.trim().toLowerCase());
    if (!link) {
      reply.code(404);
      return { error: 'SmartLink not found.' };
    }
    const button = link.buttons.find(b => b.id === body.buttonId && b.active);
    if (!button) return { ok: true, clicks: 0, url: '' };
    const measured = await measuredLink(ownerRef.userId, link, bot ? undefined : button.counterId || 'legacy:' + button.id);
    const clicked = measured.buttons.find(b => b.id === button.id)!;
    if (!bot && clicked.label && ownerRef.blogId) {
      // Same identity and landing attribution as the view that preceded this click.
      const tracking = resolvePublicPageTracking({
        bmCookie: getCookieValue(req, '_bm'),
        input: body,
        pagePath: `/bio/${measured.slug}`
      });
      await recordBrandWebEvent({
        repo,
        blogId: ownerRef.blogId,
        visitorId: tracking.visitorId,
        sessionId: tracking.sessionId,
        eventType: 'smartlink_click',
        eventName: `click:${clicked.label.slice(0, 40)}`,
        path: `/bio/${measured.slug}`,
        utmSource: tracking.utmSource,
        utmMedium: tracking.utmMedium,
        referrer: tracking.referrer,
        countryCode: req.countryCode || req.headers?.['cf-ipcountry'] || null
      });
    }
    return { ok: true, clicks: clicked.clicks, url: clicked.url };
  });

  // ==========================================
  // Advertising Campaigns
  // ==========================================
  app.get('/api/v2/advertising/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as {
      blogId?: string;
      platform?: string;
      days?: string;
      dateFrom?: string;
      dateTo?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const brand = access.brand;
    const blogId = brand.blogId;
    const hasIntervalRequest = Boolean(q.days || q.dateFrom || q.dateTo);
    let requestedInterval: { dateFrom: string; dateTo: string; days: number } | null = null;
    if (hasIntervalRequest) {
      const parsed = resolveReportingInterval({
        days: q.days,
        dateFrom: q.dateFrom,
        dateTo: q.dateTo,
        timeZone: brand.timezone
      });
      if (!parsed.ok) {
        reply.code(400);
        return { error: parsed.error };
      }
      requestedInterval = { dateFrom: parsed.dateFrom, dateTo: parsed.dateTo, days: parsed.days };
    }
    const connectedAdPlatforms = (['metaAds', 'googleAds', 'tiktokAds'] as const).filter(
      (p) => brand.connections[p]?.connected
    );
    const pendingGeneration = brand.metaAdsSyncCursor?.generationId;
    let campaigns = access.owner.workspace.adCampaigns
      .filter((c) => c.blogId === blogId)
      .map((c) => {
        const imported = isImportedAdCampaign(c);
        // Meta rows imported before conversions were requested carry hard-coded zeros, not
        // measurements: they are unavailable until the next sync reads the purchase actions.
        const unmeasuredConversions = imported && c.platform === 'metaAds' && !c.conversionDefinition;
        // Which import the figures belong to. Only a completed import is reported as current.
        const published =
          c.platform === 'metaAds'
            ? brand.metaAdsImport?.generationId
            : c.platform === 'googleAds'
              ? brand.googleAdsImport?.generationId
              : c.platform === 'tiktokAds'
                ? brand.tiktokAdsImport?.generationId
                : undefined;
        let metricsStatus: 'current' | 'pending' | 'stale' | 'window_unknown' | 'window_mismatch' | 'local' = !imported
          ? 'local'
          : !c.importGeneration || !c.metricsWindow
            ? 'window_unknown'
            : c.importGeneration === published
              ? 'current'
              : pendingGeneration && c.importGeneration === pendingGeneration
                ? 'pending'
                : 'stale';
        let measured = unmeasuredConversions ? { ...c, conversions: null, revenue: null } : { ...c };
        if (requestedInterval && imported && metricsStatus === 'current') {
          const { dateFrom: winFrom, dateTo: winTo, days: winDays } = requestedInterval;
          const exactWindowMatch =
            c.metricsWindow?.since === winFrom && c.metricsWindow?.until === winTo;
          if (!exactWindowMatch) {
            const hasDailySeries = Array.isArray(c.dailyMetrics) && c.dailyMetrics.length > 0;
            const windowCoversRequest = Boolean(
              c.metricsWindow?.since &&
                c.metricsWindow?.until &&
                c.metricsWindow.since <= winFrom &&
                c.metricsWindow.until >= winTo
            );
            const zeroDeliveryWithinWindow =
              windowCoversRequest && c.spend === 0 && c.impressions === 0 && c.clicks === 0;
            if (hasDailySeries) {
              const inWin = c.dailyMetrics!.filter((pt) => pt.date >= winFrom && pt.date <= winTo);
              const spend = Number(inWin.reduce((s, pt) => s + pt.spend, 0).toFixed(2));
              const impressions = inWin.reduce((s, pt) => s + pt.impressions, 0);
              const clicks = inWin.reduce((s, pt) => s + pt.clicks, 0);
              const convRows = inWin.filter((pt) => pt.conversions !== null);
              const revRows = inWin.filter((pt) => pt.revenue !== null);
              const conversions =
                convRows.length > 0
                  ? convRows.reduce((s, pt) => s + (pt.conversions ?? 0), 0)
                  : c.conversionDefinition && inWin.length === 0
                    ? 0
                    : null;
              const revenue =
                revRows.length > 0
                  ? Number(revRows.reduce((s, pt) => s + (pt.revenue ?? 0), 0).toFixed(2))
                  : c.conversionDefinition && inWin.length === 0
                    ? 0
                    : null;
              measured = {
                ...measured,
                spend,
                impressions,
                clicks,
                conversions,
                revenue,
                metricsWindow: { since: winFrom, until: winTo, preset: q.dateFrom ? 'custom' : `last_${winDays}d` }
              };
            } else if (zeroDeliveryWithinWindow) {
              measured = {
                ...measured,
                metricsWindow: { since: winFrom, until: winTo, preset: q.dateFrom ? 'custom' : `last_${winDays}d` }
              };
            } else {
              metricsStatus = 'window_mismatch';
            }
          }
        }
        return {
          ...measured,
          metricsStatus,
          // Unit cost and return of this row; null when the denominator is missing or zero (#150).
          ...campaignUnitRatios(measured),
          source: c.source ?? (imported ? 'imported' : 'local'),
          providerManageUrl: imported
            ? c.providerManageUrl || getProviderManageUrl(c.platform)
            : c.providerManageUrl
        };
      });
    if (q.platform && q.platform !== 'ALL') {
      campaigns = campaigns.filter((c) => c.platform === q.platform);
    }
    // Totals: one row per currency, never face values of different currencies added together, and
    // only rows of the completed import matching the requested window.
    const counted = campaigns.filter(
      (c) => c.metricsStatus !== 'pending' && c.metricsStatus !== 'stale' && c.metricsStatus !== 'window_mismatch'
    );
    const byCurrency = new Map<
      string,
      {
        currency: string | null;
        spend: number;
        clicks: number;
        revenue: number;
        revenueSpend: number;
        revenueCampaigns: number;
        campaigns: number;
      }
    >();
    const windowKeys = new Map<string, { platform: string; since: string | null; until: string | null; preset: string; asOf: string | null }>();
    let windowUnknownCampaigns = 0;
    for (const c of counted) {
      const hasMoney = c.spend > 0 || (c.revenue ?? 0) > 0;
      if (c.metricsStatus === 'window_unknown' && (hasMoney || c.impressions > 0)) windowUnknownCampaigns += 1;
      if (c.metricsStatus === 'current' && c.metricsWindow) {
        const key = `${c.platform}|${c.metricsWindow.since}|${c.metricsWindow.until}`;
        const prior = windowKeys.get(key);
        const asOf = c.metricsAsOf ?? null;
        if (!prior) windowKeys.set(key, { platform: c.platform, ...c.metricsWindow, asOf });
        else if (asOf && (!prior.asOf || asOf > prior.asOf)) prior.asOf = asOf;
      }
      if (!hasMoney) continue;
      const currency = c.currency?.trim().toUpperCase() || null;
      const bucket = byCurrency.get(currency ?? '') ?? {
        currency,
        spend: 0,
        clicks: 0,
        revenue: 0,
        revenueSpend: 0,
        revenueCampaigns: 0,
        campaigns: 0
      };
      bucket.spend += c.spend;
      // Clicks of the same campaigns whose spend is in this bucket: the only clicks that spend bought.
      bucket.clicks += c.clicks;
      bucket.campaigns += 1;
      // ROAS only over campaigns whose purchase value was reported; the others are not zero revenue.
      if (c.revenue !== null) {
        bucket.revenue += c.revenue;
        bucket.revenueSpend += c.spend;
        bucket.revenueCampaigns += 1;
      }
      byCurrency.set(currency ?? '', bucket);
    }
    const spendByCurrency = [...byCurrency.values()].map((b) => ({
      currency: b.currency,
      spend: b.spend,
      clicks: b.clicks,
      // null = no click was recorded for this spend; never a cost of 0.
      cpc: ratioOrNull(b.spend, b.clicks),
      revenue: b.revenueCampaigns > 0 ? b.revenue : null,
      roas: b.revenueCampaigns > 0 && b.revenueSpend > 0 ? b.revenue / b.revenueSpend : null,
      campaigns: b.campaigns
    }));
    const distinctWindows = new Set([...windowKeys.values()].map((w) => `${w.since}|${w.until}`));
    let blendedRoas: number | null = null;
    let blendedRoasNote: string | null = null;
    if (spendByCurrency.length > 1) {
      blendedRoasNote = 'Not shown: spend and revenue are in different currencies. See ROAS per currency.';
    } else if (spendByCurrency.length === 1 && spendByCurrency[0].currency === null) {
      blendedRoasNote = 'Not shown: the provider did not return a currency for these amounts.';
    } else if (distinctWindows.size > 1 || (windowUnknownCampaigns > 0 && distinctWindows.size > 0)) {
      blendedRoasNote = 'Not shown: campaign figures cover different date windows.';
    } else if (spendByCurrency.length === 1) {
      blendedRoas = spendByCurrency[0].roas;
      if (blendedRoas === null) blendedRoasNote = 'No purchase value was reported.';
      else if (windowUnknownCampaigns > 0) blendedRoasNote = 'Date window of these figures is unknown until the next completed import.';
    }
    // Average CPC follows the same rule as blended ROAS: one verified currency and one date window.
    let avgCpc: number | null = null;
    let avgCpcNote: string | null = null;
    if (spendByCurrency.length > 1) {
      avgCpcNote = 'Not shown: spend is in different currencies. See spend and clicks per currency.';
    } else if (spendByCurrency.length === 1 && spendByCurrency[0].currency === null) {
      avgCpcNote = 'Not shown: the provider did not return a currency for this spend.';
    } else if (distinctWindows.size > 1 || (windowUnknownCampaigns > 0 && distinctWindows.size > 0)) {
      avgCpcNote = 'Not shown: campaign figures cover different date windows.';
    } else if (spendByCurrency.length === 1) {
      avgCpc = spendByCurrency[0].cpc;
      if (avgCpc === null) avgCpcNote = 'No clicks were recorded for this spend.';
    }
    return {
      data: {
        connectedPlatforms: connectedAdPlatforms,
        campaigns,
        totals: {
          spendByCurrency,
          impressions: counted.reduce((sum, c) => sum + c.impressions, 0),
          clicks: counted.reduce((sum, c) => sum + c.clicks, 0),
          avgCpc,
          avgCpcCurrency: avgCpc === null ? null : spendByCurrency[0].currency,
          avgCpcNote,
          blendedRoas,
          blendedRoasNote,
          windows: [...windowKeys.values()],
          windowUnknownCampaigns,
          excluded: {
            pending: campaigns.filter((c) => c.metricsStatus === 'pending').length,
            stale: campaigns.filter((c) => c.metricsStatus === 'stale').length,
            windowMismatch: campaigns.filter((c) => c.metricsStatus === 'window_mismatch').length
          },
          requestedInterval
        }
      }
    };
  });

  // Explicit recovery for operation markers that no request will ever clean up (the request that
  // registered them ended without saving its completion, e.g. storage failed after Meta confirmed
  // the write). Signed-in browser session only. It reads the campaign's live state from Meta
  // first and changes nothing when that read fails. It then applies the live state, removes only
  // the markers it saw before the read, and leaves every linked approval consumed: completion is
  // tracked here, replay eligibility is not restored. A request that is in fact still in flight
  // stays fenced: when it finishes it no longer finds its own marker last in the list, treats the
  // update as overlapped and reconciles from Meta instead of applying its own acknowledgement.
  app.post('/api/v2/advertising/campaigns/:id/reconcile-operations', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Reconciling campaign operation markers requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      auth.user,
      (owner) => {
        const hit = owner.workspace.adCampaigns.find((c) => c.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireAdmin: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Campaign not found.' : found.error };
    }
    const cmp = found.item;
    if (cmp.source !== 'imported' || cmp.platform !== 'metaAds') {
      reply.code(400);
      return { error: 'Only imported Meta Ads campaigns keep provider operation markers.' };
    }
    // Only markers that existed when this request started are candidates: one registered while
    // it runs belongs to a newer request.
    const firstSeenStatusOps = Array.isArray(cmp.activeStatusOps) ? [...cmp.activeStatusOps] : [];
    const firstSeenBudgetOps = Array.isArray(cmp.activeBudgetOps) ? [...cmp.activeBudgetOps] : [];
    if (firstSeenStatusOps.length === 0 && firstSeenBudgetOps.length === 0) {
      return { data: cmp, clearedMarkers: 0, detail: 'No unfinished operation markers on this campaign.' };
    }
    // The provider read and the save are separate steps. Another update can register, write to
    // Meta, record its result and remove its own marker in between; checking only the markers
    // that remain would then apply the value read before that update. Each attempt therefore
    // notes the field generation (and stored value) before its read and compares both inside the
    // save. If either moved, nothing is saved and the whole reconciliation is repeated with a
    // new read, a bounded number of times.
    const RECONCILE_ATTEMPTS = 3;
    let snapshot: AdCampaign = cmp;
    for (let attempt = 0; attempt < RECONCILE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        const reread = (await repo.getUserById(found.owner.userId))?.workspace.adCampaigns.find((c) => c.id === id);
        if (!reread) {
          reply.code(404);
          return { error: 'Campaign not found.' };
        }
        snapshot = reread;
      }
      const seenStatusOps = firstSeenStatusOps.filter((tok) => (snapshot.activeStatusOps ?? []).includes(tok));
      const seenBudgetOps = firstSeenBudgetOps.filter((tok) => (snapshot.activeBudgetOps ?? []).includes(tok));
      if (seenStatusOps.length === 0 && seenBudgetOps.length === 0) {
        return { data: snapshot, clearedMarkers: 0, detail: 'No unfinished operation markers on this campaign.' };
      }
      const seenStatusGeneration = snapshot.statusOpGeneration;
      const seenBudgetGeneration = snapshot.budgetOpGeneration;
      const seenStatus = snapshot.status;
      const seenDailyBudget = snapshot.dailyBudget;
      const live = await reconcileRemoteAdCampaignState({ repo, env: req.env, blogId: snapshot.blogId, campaign: snapshot });
      if (
        !live ||
        (seenStatusOps.length > 0 && !live.status) ||
        (seenBudgetOps.length > 0 && live.dailyBudget === undefined)
      ) {
        reply.code(502);
        return {
          error:
            'The live campaign state could not be read from Meta Ads. Operation markers were left unchanged.',
          code: 'PROVIDER_RECONCILIATION_FAILED',
          providerManageUrl: getProviderManageUrl(cmp.platform)
        };
      }
      const saved = await runAtomicUserMutation(repo, found.owner.userId, (fresh) => {
        const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
        if (!target) return { save: false, value: { kind: 'not_found' as const } };
        const cleared = new Set<string>();
        // The lists are kept as arrays (never deleted) even when empty: an in-flight request detects
        // that its marker was removed by finding the list without its own token at the end.
        const clearField = (
          seen: string[],
          current: string[] | undefined
        ): { remaining: string[]; removedAny: boolean } => {
          const remaining = (Array.isArray(current) ? current : []).filter((tok) => !seen.includes(tok));
          for (const tok of seen) if ((current ?? []).includes(tok)) cleared.add(tok);
          return { remaining, removedAny: remaining.length !== (current ?? []).length };
        };
        const status = clearField(seenStatusOps, target.activeStatusOps);
        const budget = clearField(seenBudgetOps, target.activeBudgetOps);
        // This read would be applied to a field with no operation left on it. If that field was
        // updated since the read began (a newer generation, or a different stored value written
        // by a path that registers no marker), the read is older than what is stored: save
        // nothing and reconcile again.
        const statusMoved =
          seenStatusOps.length > 0 && status.remaining.length === 0 && status.removedAny &&
          (target.statusOpGeneration !== seenStatusGeneration || target.status !== seenStatus);
        const budgetMoved =
          seenBudgetOps.length > 0 && budget.remaining.length === 0 && budget.removedAny &&
          (target.budgetOpGeneration !== seenBudgetGeneration || target.dailyBudget !== seenDailyBudget);
        if (statusMoved || budgetMoved) return { save: false, value: { kind: 'repeat' as const } };
        if (seenStatusOps.length > 0) {
          target.activeStatusOps = status.remaining;
          // A marker registered after the read-back belongs to a newer request: keep its overlap
          // flag so that request reconciles for itself, and do not apply the older read.
          if (status.remaining.length === 0) {
            target.statusOverlapDetected = false;
            if (status.removedAny && live.status) target.status = live.status;
          }
        }
        if (seenBudgetOps.length > 0) {
          target.activeBudgetOps = budget.remaining;
          if (budget.remaining.length === 0) {
            target.budgetOverlapDetected = false;
            if (budget.removedAny && live.dailyBudget !== undefined) target.dailyBudget = live.dailyBudget;
          }
        }
        if (cleared.size === 0) return { save: false, value: { kind: 'done' as const, target, cleared: 0 } };
        stampAdCampaignFieldGenerations(target, { status: status.removedAny, budget: budget.removedAny });
        if (live.currency) target.currency = live.currency;
        if (live.currencyOffset) target.currencyOffset = live.currencyOffset;
        for (const task of fresh.workspace.reviewTasks) {
          if (!task.pendingOpToken || !cleared.has(task.pendingOpToken)) continue;
          // A recorded no-write outcome keeps its own retry/release path; leave that task as is.
          if (getPendingNoWriteApprovalRelease(task)) continue;
          delete task.pendingOpToken;
          if (!task.consumedAt) task.consumedAt = new Date().toISOString();
          task.executionDetail =
            'Operation marker cleared by a signed-in operator after reading the live Meta Ads campaign state. The approval stays consumed; request a fresh approval for another change.';
        }
        return { save: true, value: { kind: 'done' as const, target, cleared: cleared.size } };
      });
      const outcome = saved?.value;
      if (!outcome || outcome.kind === 'not_found') {
        reply.code(404);
        return { error: 'Campaign not found.' };
      }
      if (outcome.kind === 'repeat') continue;
      return {
        data: outcome.target,
        clearedMarkers: outcome.cleared,
        providerSynced: true,
        detail: 'Reconciled live Meta Ads state and cleared unfinished operation markers.'
      };
    }
    reply.code(409);
    return {
      code: 'CAMPAIGN_UPDATE_IN_PROGRESS',
      error:
        'This campaign kept being updated while its live state was read from Meta Ads. Operation markers were left unchanged; try again once the other updates have finished.',
      providerManageUrl: getProviderManageUrl(cmp.platform)
    };
  });

  app.post('/api/v2/advertising/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<AdCampaign>;
    if (!body.name?.trim() || !body.platform) {
      reply.code(400);
      return { error: 'Campaign name and platform are required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const currency = (body.currency || access.brand.currency || 'USD').trim().toUpperCase();
    if (body.dailyBudget !== undefined && !validDailyBudget(body.dailyBudget)) {
      reply.code(400);
      return { error: 'Invalid daily budget.' };
    }
    const campaign: AdCampaign = {
      id: randomToken('cmp', 4),
      blogId: access.brand.blogId,
      platform: body.platform,
      name: body.name.trim(),
      objective: body.objective?.trim() || 'Traffic',
      status: 'ACTIVE',
      dailyBudget: Number(body.dailyBudget) || 25,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: 0,
      source: 'local',
      currency,
      currencyOffset: getMetaCurrencyOffset(currency)
    };
    await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        fresh.workspace.adCampaigns.unshift(campaign);
        return { save: true, value: campaign };
      },
      { initialUser: access.owner }
    );
    return { data: campaign };
  });

  app.patch('/api/v2/advertising/campaigns/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<AdCampaign>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.adCampaigns.find((c) => c.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireAdmin: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Campaign not found.' : found.error };
    }
    const cmp = found.item;
    if (body.dailyBudget !== undefined) {
      if (!validDailyBudget(body.dailyBudget)) {
        reply.code(400);
        return { error: 'Daily budget must be positive and at most 10,000,000 campaign currency units.' };
      }
      if (isImportedAdCampaign(cmp) && auth.authMethod !== 'api_token' &&
          (req.body as { confirmDailyBudget?: number }).confirmDailyBudget !== body.dailyBudget) {
        reply.code(400);
        return { error: 'Confirm the live budget by sending confirmDailyBudget equal to dailyBudget.' };
      }
    }
    const preRequestStatus = cmp.status;
    const preRequestBudget = cmp.dailyBudget;
    const nextStatus =
      body.status === 'ACTIVE' || body.status === 'PAUSED' ? body.status : undefined;
    const nextDailyBudget =
      typeof body.dailyBudget === 'number' && body.dailyBudget > 0 ? body.dailyBudget : undefined;

    const expectedAdHash =
      auth.authMethod === 'api_token'
        ? await computeActionPayloadHash('ad_campaign_update', {
            campaignId: id,
            ...(nextStatus !== undefined ? { nextStatus } : {}),
            ...(nextDailyBudget !== undefined ? { nextDailyBudget } : {})
          })
        : null;

    if (isImportedAdCampaign(cmp)) {
      const opToken = randomToken('adop', 8);
      const wantsStatus = nextStatus !== undefined;
      const wantsBudget = nextDailyBudget !== undefined;
      let approvedAdTaskId: string | null = null;
      let approvedClaimIso = '';

      // Atomically reserve approval consumption (when api_token) AND register in-flight operation
      // markers in ONE mutation so a registration failure never strands a consumed approval.
      if (auth.authMethod === 'api_token' || wantsStatus || wantsBudget) {
        const claimIso = new Date().toISOString();
        approvedClaimIso = claimIso;
        const prep = await runAtomicUserMutation(
          repo,
          found.owner.userId,
          (fresh) => {
            const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
            if (!target) return { save: false, value: { kind: 'not_found' as const } };
            let matchedId: string | null = null;
            let healedFailedOpToken: string | undefined;
            if (auth.authMethod === 'api_token') {
              const matched = fresh.workspace.reviewTasks.find((t) => {
                if (
                  t.blogId !== cmp.blogId ||
                  t.actionKind !== 'ad_campaign_update' ||
                  t.status !== 'APPROVED' ||
                  t.approvedVia !== 'human_session' ||
                  t.stale ||
                  t.actionPayloadHash !== expectedAdHash
                ) {
                  return false;
                }
                if (!t.consumedAt) return true;
                // Recover ONLY an exact prior confirmed no-write reservation whose cleanup save failed transiently.
                return Boolean(getPendingNoWriteApprovalRelease(t, 'Reserved for REST ad campaign update.'));
              });
              if (!matched) return { save: false, value: { kind: 'approval_required' as const } };
              if (matched.consumedAt) {
                healedFailedOpToken = getPendingNoWriteApprovalRelease(matched)?.opToken;
              }
              matched.consumedAt = claimIso;
              delete matched.noWriteEvidence;
              matched.pendingOpToken = opToken;
              matched.executionDetail = 'Reserved for REST ad campaign update.';
              matchedId = matched.id;
            }
            if (healedFailedOpToken) {
              // Strip ONLY the recovered failed attempt's operation marker in this same mutation
              // while preserving markers belonging to any other in-flight edits.
              // Only touch a field the recovered attempt was registered on, and clear its overlap
              // flag by the same rule as every completion path (no operation left on that field).
              if (
                Array.isArray(target.activeStatusOps) &&
                target.activeStatusOps.includes(healedFailedOpToken)
              ) {
                target.activeStatusOps = target.activeStatusOps.filter((t) => t !== healedFailedOpToken);
                if (target.activeStatusOps.length === 0) target.statusOverlapDetected = false;
              }
              if (
                Array.isArray(target.activeBudgetOps) &&
                target.activeBudgetOps.includes(healedFailedOpToken)
              ) {
                target.activeBudgetOps = target.activeBudgetOps.filter((t) => t !== healedFailedOpToken);
                if (target.activeBudgetOps.length === 0) target.budgetOverlapDetected = false;
              }
            }
            // Durable no-write evidence allows marker cleanup before registering another edit.
            retireFinishedAdOperationMarkers(fresh.workspace.reviewTasks, target);
            trackAdOperation(target, opToken, { status: wantsStatus, budget: wantsBudget }, true);
            return { save: true, value: { kind: 'ok' as const, taskId: matchedId } };
          },
          { initialUser: found.owner }
        );
        if (!prep || prep.value.kind === 'not_found') {
          reply.code(404);
          return { error: 'Campaign not found.' };
        }
        if (prep.value.kind === 'approval_required') {
          reply.code(403);
          return {
            code: 'APPROVAL_REQUIRED',
            error:
              'Modifying ad campaigns via API token requires an unconsumed human-approved ReviewTask matching the exact SHA-256 payload hash.'
          };
        }
        approvedAdTaskId = prep.value.taskId;
      }

      const retainForReconciliation = async () => {
        await runAtomicUserMutation(repo, found.owner.userId, (fresh) => {
          const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
          if (!target) return { save: false, value: false };
          trackAdOperation(target, opToken, { status: wantsStatus, budget: wantsBudget }, true);
          return { save: true, value: true };
        });
      };

      let remote: Awaited<ReturnType<typeof updateRemoteAdCampaign>>;
      try {
        remote = await updateRemoteAdCampaign({
          repo,
          env: req.env,
          blogId: cmp.blogId,
          campaign: cmp,
          nextStatus,
          nextDailyBudget
        });
      } catch (err) {
        await retainForReconciliation();
        throw err;
      }
      if (!remote.ok) {
        let cleanupSaved = false;
        const cleanupAttempts = remote.confirmedNoWrite ? 3 : 1;
        for (let attempt = 0; attempt < cleanupAttempts; attempt += 1) {
          try {
            await runAtomicUserMutation(repo, found.owner.userId, (fresh) => {
              const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
              if (target) {
                trackAdOperation(target, opToken, { status: wantsStatus, budget: wantsBudget }, !remote.confirmedNoWrite);
              }
              const task = fresh.workspace.reviewTasks.find((t) => t.id === approvedAdTaskId);
              if (task) {
                delete task.pendingOpToken;
                if (remote.confirmedNoWrite) {
                  delete task.consumedAt;
                  task.executionDetail = `Upstream rejected (no write): ${remote.error}`;
                } else {
                  // Keep consumedAt held when the remote POST may have succeeded; reconcile first.
                  // Re-hold it if the reservation was released while this call was in flight.
                  if (!task.consumedAt) task.consumedAt = approvedClaimIso;
                  task.executionDetail = `Unconfirmed upstream Meta Ads outcome (${remote.code}); reconcile live campaign state before retrying.`;
                }
              }
              return { save: true, value: true };
            });
            cleanupSaved = true;
            break;
          } catch {
            if (attempt < cleanupAttempts - 1) {
              await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
            }
          }
        }
        if (!cleanupSaved && remote.confirmedNoWrite && approvedAdTaskId) {
          const evidenceSaved = await recordPendingNoWriteApprovalRelease(repo, found.owner.userId, approvedAdTaskId, {
            claimIso: approvedClaimIso,
            opToken,
            reservationDetail: 'Reserved for REST ad campaign update.'
          });
          reply.code(503);
          return {
            error:
              noWriteRecoveryMessage(evidenceSaved),
            code: 'APPROVAL_RELEASE_PENDING',
            confirmedNoWrite: true,
            taskId: approvedAdTaskId,
            providerManageUrl: remote.providerManageUrl
          };
        }
        reply.code(remote.status);
        return {
          error: remote.error,
          code: remote.code,
          providerManageUrl: remote.providerManageUrl
        };
      }

      // Check whether ANY overlapping same-field mutation ran while Meta was responding
      // (catches ABA races such as ACTIVE -> PAUSED -> ACTIVE where acks arrive out of order).
      const latestOwner = await repo.getUserById(found.owner.userId);
      const latestCmp = latestOwner?.workspace.adCampaigns.find((c) => c.id === id);
      const statusOverlapped = Boolean(
        wantsStatus &&
          latestCmp &&
          (latestCmp.statusOverlapDetected ||
            (Array.isArray(latestCmp.activeStatusOps) &&
              (latestCmp.activeStatusOps.length > 1 ||
                latestCmp.activeStatusOps[latestCmp.activeStatusOps.length - 1] !== opToken)) ||
            (latestCmp.status !== preRequestStatus && latestCmp.status !== remote.confirmedStatus))
      );
      const budgetOverlapped = Boolean(
        wantsBudget &&
          latestCmp &&
          (latestCmp.budgetOverlapDetected ||
            (Array.isArray(latestCmp.activeBudgetOps) &&
              (latestCmp.activeBudgetOps.length > 1 ||
                latestCmp.activeBudgetOps[latestCmp.activeBudgetOps.length - 1] !== opToken)) ||
            (latestCmp.dailyBudget !== preRequestBudget &&
              latestCmp.dailyBudget !== remote.confirmedDailyBudget))
      );

      let applyStatus = remote.confirmedStatus;
      let applyBudget = remote.confirmedDailyBudget;
      let reconciledDetail = remote.providerDetail;
      if (statusOverlapped || budgetOverlapped) {
        const live = await reconcileRemoteAdCampaignState({
          repo,
          env: req.env,
          blogId: cmp.blogId,
          campaign: {
            ...(latestCmp ?? cmp),
            currency: remote.confirmedCurrency || latestCmp?.currency || cmp.currency
          }
        });
        if (!live) {
          await retainForReconciliation();
          reply.code(502);
          return {
            error:
              'Overlapping Meta Ads updates were detected and authoritative provider state reconciliation failed. Local state was preserved without applying a stale acknowledgement.',
            code: 'PROVIDER_RECONCILIATION_FAILED',
            providerManageUrl: getProviderManageUrl(cmp.platform)
          };
        }
        if (statusOverlapped) {
          if (!live.status) {
            await retainForReconciliation();
            reply.code(502);
            return {
              error: 'Meta Ads reconciliation response omitted campaign status.',
              code: 'PROVIDER_RECONCILIATION_FAILED',
              providerManageUrl: getProviderManageUrl(cmp.platform)
            };
          }
          applyStatus = live.status;
        }
        if (budgetOverlapped) {
          if (live.dailyBudget === undefined) {
            await retainForReconciliation();
            reply.code(502);
            return {
              error: 'Meta Ads reconciliation response omitted daily_budget.',
              code: 'PROVIDER_BUDGET_UNCONFIRMED',
              providerManageUrl: getProviderManageUrl(cmp.platform)
            };
          }
          applyBudget = live.dailyBudget;
        }
        reconciledDetail = `Reconciled live Meta Ads state after overlapping update`;
      }

      // Merge ONLY fields confirmed by THIS operation (or authoritative reconciliation) against a
      // fresh workspace revision, and clear this request's in-flight operation token.
      // The provider write is confirmed at this point, so this save is what records completion:
      // it applies the confirmed state, removes this operation's marker and keeps the approval
      // consumed. A storage error here used to end the request with the marker still registered
      // and nothing able to retire it (a successful write has no no-write evidence). Retry the
      // same idempotent save before giving up; if every attempt fails the marker stays (fail
      // closed) until a signed-in person reconciles the campaign.
      const completeConfirmedUpdate = () => runAtomicUserMutation(repo, found.owner.userId, (fresh) => {
        const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
        if (!target) return { save: false, value: null };
        if (applyStatus !== undefined) target.status = applyStatus;
        if (applyBudget !== undefined) target.dailyBudget = applyBudget;
        // Stamped again when the result is recorded: an operator reconciliation that began after
        // this update registered, and read Meta before this write landed, must not apply that
        // read, even when the value recorded here equals the one stored before.
        stampAdCampaignFieldGenerations(target, { status: wantsStatus, budget: wantsBudget });
        if (remote.confirmedCurrency) target.currency = remote.confirmedCurrency;
        if (remote.confirmedCurrencyOffset) target.currencyOffset = remote.confirmedCurrencyOffset;
        if (wantsStatus && Array.isArray(target.activeStatusOps)) {
          target.activeStatusOps = target.activeStatusOps.filter((t) => t !== opToken);
          if (target.activeStatusOps.length === 0) target.statusOverlapDetected = false;
        }
        if (wantsBudget && Array.isArray(target.activeBudgetOps)) {
          target.activeBudgetOps = target.activeBudgetOps.filter((t) => t !== opToken);
          if (target.activeBudgetOps.length === 0) target.budgetOverlapDetected = false;
        }
        target.source = 'imported';
        target.providerManageUrl = target.providerManageUrl || getProviderManageUrl(target.platform);
        if (approvedAdTaskId) {
          const task = fresh.workspace.reviewTasks.find((t) => t.id === approvedAdTaskId);
          if (task) {
            if (!task.consumedAt) task.consumedAt = new Date().toISOString();
            delete task.pendingOpToken;
            task.executionDetail = reconciledDetail || 'Updated imported ad campaign via approved API token.';
          }
        }
        return { save: true, value: target };
      });
      let saved: Awaited<ReturnType<typeof completeConfirmedUpdate>> | undefined;
      const completionAttempts = 3;
      for (let attempt = 0; attempt < completionAttempts; attempt += 1) {
        try {
          saved = await completeConfirmedUpdate();
          break;
        } catch (err) {
          if (attempt === completionAttempts - 1) throw err;
          await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
        }
      }
      if (!saved?.value) {
        reply.code(404);
        return { error: 'Campaign not found.' };
      }
      return { data: saved.value, providerSynced: true, detail: reconciledDetail };
    }

    // For local campaigns, validate and consume approval in the EXACT SAME atomic mutation that
    // updates the campaign so a failed save never strands a consumed approval.
    const savedLocal = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const target = fresh.workspace.adCampaigns.find((c) => c.id === id);
        if (!target) return { save: false, value: { kind: 'not_found' as const } };
        if (auth.authMethod === 'api_token') {
          const matched = fresh.workspace.reviewTasks.find(
            (t) =>
              t.blogId === cmp.blogId &&
              t.actionKind === 'ad_campaign_update' &&
              t.status === 'APPROVED' &&
              t.approvedVia === 'human_session' &&
              !t.stale &&
              !t.consumedAt &&
              t.actionPayloadHash === expectedAdHash
          );
          if (!matched) return { save: false, value: { kind: 'approval_required' as const } };
          matched.consumedAt = new Date().toISOString();
          matched.executionDetail = 'Updated local ad campaign via approved API token.';
        }
        if (nextStatus) target.status = nextStatus;
        if (nextDailyBudget !== undefined) target.dailyBudget = nextDailyBudget;
        target.source = 'local';
        return { save: true, value: { kind: 'ok' as const, campaign: target } };
      },
      { initialUser: found.owner }
    );
    if (!savedLocal || savedLocal.value.kind === 'not_found') {
      reply.code(404);
      return { error: 'Campaign not found.' };
    }
    if (savedLocal.value.kind === 'approval_required') {
      reply.code(403);
      return {
        code: 'APPROVAL_REQUIRED',
        error:
          'Modifying ad campaigns via API token requires an unconsumed human-approved ReviewTask matching the exact SHA-256 payload hash.'
      };
    }
    return { data: savedLocal.value.campaign, providerSynced: false };
  });

  // ==========================================
  // Universal AI Agent Connector (OpenAPI 3.1 + Remote MCP Streamable HTTP)
  // ==========================================
  app.get('/api/v2/openapi.json', async (req, reply) => {
    reply.header('Cache-Control', 'public, max-age=300');
    reply.header('Access-Control-Allow-Origin', '*');
    const origin = getRequestOrigin(req) || 'https://voution.com';
    return buildOpenApiSpec(origin);
  });

  // ==========================================
  // Phase 4: OAuth 2.1 + PKCE (S256) + Dynamic Client Registration for Remote MCP
  // (RFC 9728, RFC 8414, RFC 7591, RFC 7009)
  // ==========================================
  const serveProtectedResourceMeta = async (req: Parameters<Parameters<typeof app.get>[1]>[0], reply: Parameters<Parameters<typeof app.get>[1]>[1]) => {
    const origin = getRequestOrigin(req) || 'https://voution.com';
    reply.header('Cache-Control', 'public, max-age=300');
    return buildProtectedResourceMetadata(origin);
  };
  app.get('/.well-known/oauth-protected-resource', serveProtectedResourceMeta);
  app.get('/.well-known/oauth-protected-resource/mcp', serveProtectedResourceMeta);

  const serveAuthServerMeta = async (req: Parameters<Parameters<typeof app.get>[1]>[0], reply: Parameters<Parameters<typeof app.get>[1]>[1]) => {
    const origin = getRequestOrigin(req) || 'https://voution.com';
    reply.header('Cache-Control', 'public, max-age=300');
    return buildAuthorizationServerMetadata(origin);
  };
  app.get('/.well-known/oauth-authorization-server', serveAuthServerMeta);
  app.get('/.well-known/openid-configuration', serveAuthServerMeta);

  app.post('/oauth/register', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:mcp-dcr:ip:${getClientIp(req)}`,
      maxHits: 30,
      windowSeconds: 900,
      message: 'Dynamic client registration rate limit reached. Try again later.'
    });
    if (rl) {
      return { error: 'temporarily_unavailable', error_description: rl.error };
    }
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const res = await registerDynamicOAuthClient(req.env, body);
    reply.header('Cache-Control', 'no-store');
    if (!res.ok) {
      reply.code(res.status);
      return { error: res.error, error_description: res.errorDescription };
    }
    reply.code(201);
    return res.response;
  });

  app.get('/oauth/authorize', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const origin = getRequestOrigin(req) || 'https://voution.com';
    const checked = await validateAuthorizeRequestParams(req.env, q, origin);
    reply.header('Cache-Control', 'no-store');
    if (!checked.ok) {
      if (checked.safeRedirectUri) {
        const errUrl = buildOAuthRedirectUrl(checked.safeRedirectUri, {
          error: checked.error,
          error_description: checked.errorDescription,
          state: checked.state
        });
        return { __redirectResponse: true as const, __redirectUrl: errUrl };
      }
      reply.code(checked.status);
      return { error: checked.error, error_description: checked.errorDescription };
    }
    const consentUrl = buildOAuthRedirectUrl(`${origin}/oauth/consent`, {
      response_type: 'code',
      client_id: checked.client.clientId,
      redirect_uri: checked.redirectUri,
      code_challenge: checked.codeChallenge,
      code_challenge_method: 'S256',
      scope: checked.requestedScopes.join(' '),
      state: checked.state,
      resource: checked.resource
    });
    return { __redirectResponse: true as const, __redirectUrl: consentUrl };
  });

  app.post('/oauth/token', async (req, reply) => {
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:mcp-token:ip:${getClientIp(req)}`,
      maxHits: 60,
      windowSeconds: 900,
      message: 'OAuth token rate limit reached. Try again shortly.'
    });
    reply.header('Cache-Control', 'no-store');
    reply.header('Pragma', 'no-cache');
    if (rl) {
      return { error: 'temporarily_unavailable', error_description: rl.error };
    }
    const params = parseOAuthRequestBody(req.body, req.rawBody, req.headers?.['content-type']);
    const { clientId, clientSecret } = extractClientCredentials(req.headers, params);
    const grantType = params.grant_type || '';

    if (grantType === 'authorization_code') {
      const exchanged = await exchangeAuthorizationCodeForTokens({
        repo,
        env: req.env,
        code: params.code,
        codeVerifier: params.code_verifier,
        redirectUri: params.redirect_uri,
        clientId,
        clientSecret,
        resource: params.resource
      });
      if (!exchanged.ok) {
        reply.code(exchanged.status);
        return { error: exchanged.error, error_description: exchanged.errorDescription };
      }
      return exchanged.tokenResponse;
    }

    if (grantType === 'refresh_token') {
      const rotated = await rotateRefreshToken({
        repo,
        env: req.env,
        refreshToken: params.refresh_token,
        clientId,
        clientSecret
      });
      if (!rotated.ok) {
        reply.code(rotated.status);
        return { error: rotated.error, error_description: rotated.errorDescription };
      }
      return rotated.tokenResponse;
    }

    reply.code(400);
    return {
      error: 'unsupported_grant_type',
      error_description: 'Supported grant_type values: authorization_code, refresh_token.'
    };
  });

  app.post('/oauth/revoke', async (req, reply) => {
    const params = parseOAuthRequestBody(req.body, req.rawBody, req.headers?.['content-type']);
    await revokeOAuthToken(repo, params.token);
    reply.header('Cache-Control', 'no-store');
    // RFC 7009: always return 200 even for unknown/already-revoked tokens
    return { ok: true };
  });

  app.get('/api/v2/mcp/oauth/authorize-preview', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'OAuth 2.1 consent requires a signed-in human browser session.'
      };
    }
    if (!auth.user.emailVerified) {
      reply.code(403);
      return {
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before authorizing OAuth 2.1 AI clients.'
      };
    }
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const checked = await validateAuthorizeRequestParams(req.env, q, getRequestOrigin(req));
    if (!checked.ok) {
      reply.code(checked.status);
      return { error: checked.errorDescription, oauthError: checked.error };
    }
    const accessibleBrands = await listAccessibleBrands(repo, auth.user);
    let redirectHost = checked.redirectUri;
    try {
      redirectHost = new URL(checked.redirectUri).host;
    } catch {
      redirectHost = checked.redirectUri;
    }
    return {
      data: {
        clientId: checked.client.clientId,
        clientName: checked.client.clientName,
        redirectUri: checked.redirectUri,
        redirectHost,
        clientVerified: false,
        state: checked.state,
        resource: checked.resource,
        requestedScopes: checked.requestedScopes,
        ignoredScopes: checked.ignoredScopes,
        accountApprovedScopes: MCP_SCOPE_CATALOG.filter((sc) =>
          hasMcpScope(auth.user.workspace.user.approvedMcpScopes, sc.id)
        ).map((sc) => sc.id),
        scopeCatalog: MCP_SCOPE_CATALOG,
        accessibleBrands: accessibleBrands.map((b) => ({
          blogId: b.blogId,
          name: b.name,
          isShared: b.isShared,
          accessRole: b.accessRole || 'OWNER'
        }))
      }
    };
  });

  app.post('/api/v2/mcp/oauth/authorize', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Approving an OAuth 2.1 AI client requires a signed-in human browser session (API tokens cannot self-authorize).'
      };
    }
    if (!auth.user.emailVerified) {
      reply.code(403);
      return {
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before authorizing OAuth 2.1 AI clients.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin for OAuth consent approval.' };
    }
    const body = (
      req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    ) as {
      decision?: 'approve' | 'deny';
      client_id?: unknown;
      redirect_uri?: unknown;
      response_type?: unknown;
      code_challenge?: unknown;
      code_challenge_method?: unknown;
      scope?: unknown;
      state?: unknown;
      resource?: unknown;
      scopes?: unknown;
      allowedBrandIds?: unknown;
    };
    const checked = await validateAuthorizeRequestParams(
      req.env,
      {
        client_id: body.client_id,
        redirect_uri: body.redirect_uri,
        response_type: body.response_type || 'code',
        code_challenge: body.code_challenge,
        code_challenge_method: body.code_challenge_method,
        scope: body.scope,
        state: body.state,
        resource: body.resource
      },
      getRequestOrigin(req)
    );
    if (!checked.ok) {
      reply.code(checked.status);
      return { error: checked.errorDescription, oauthError: checked.error };
    }

    if (body.decision === 'deny') {
      return {
        data: {
          decision: 'deny',
          redirectUrl: buildOAuthRedirectUrl(checked.redirectUri, {
            error: 'access_denied',
            error_description: 'The user denied the authorization request.',
            state: checked.state
          })
        }
      };
    }

    let finalScopes = checked.requestedScopes;
    if (body.scopes !== undefined) {
      const validated = validateMcpScopesInput(body.scopes);
      if (!validated.ok) {
        reply.code(400);
        return { error: validated.error };
      }
      if (validated.scopes.length === 0) {
        reply.code(400);
        return { error: 'Select at least one MCP scope to approve this connection.' };
      }
      finalScopes = validated.scopes;
    }

    // Optional per-brand restriction (team / role-scoped MCP access)
    let allowedBrandIds: number[] | null = null;
    if (Array.isArray(body.allowedBrandIds) && body.allowedBrandIds.length > 0) {
      const accessibleSet = new Set(await listAccessibleBlogIds(repo, auth.user));
      const cleanIds: number[] = [];
      for (const rawId of body.allowedBrandIds) {
        const num = Number(rawId);
        if (!Number.isInteger(num) || !accessibleSet.has(num)) {
          reply.code(400);
          return { error: `Brand ID ${String(rawId)} is not accessible to your account.` };
        }
        if (!cleanIds.includes(num)) cleanIds.push(num);
      }
      if (cleanIds.length > 0 && cleanIds.length < accessibleSet.size) {
        allowedBrandIds = cleanIds;
      }
    }

    // SEC-08: Consent NEVER widens account-wide approvedMcpScopes. Every approved scope on a grant
    // must already be explicitly enabled in Settings -> API, MCP & 2FA.
    const disallowedScopes = finalScopes.filter(
      (sc) => !hasMcpScope(auth.user.workspace.user.approvedMcpScopes, sc)
    );
    if (disallowedScopes.length > 0) {
      reply.code(400);
      return {
        code: 'SCOPE_NOT_ENABLED_ON_ACCOUNT',
        error: `Scope(s) not enabled on your account: ${disallowedScopes.join(', ')}. Enable them in Settings -> API, MCP & 2FA first before granting them to an OAuth client.`
      };
    }

    const code = await issueAuthorizationCode(req.env, {
      userId: auth.user.userId,
      client: checked.client,
      redirectUri: checked.redirectUri,
      scopes: finalScopes,
      allowedBrandIds,
      codeChallenge: checked.codeChallenge,
      resource: checked.resource
    });
    if (!code) {
      reply.code(503);
      return { error: 'APP_ENCRYPTION_KEY must be configured to issue OAuth authorization codes.' };
    }

    reply.header('Cache-Control', 'no-store');
    return {
      data: {
        decision: 'approve',
        redirectUrl: buildOAuthRedirectUrl(checked.redirectUri, {
          code,
          state: checked.state
        })
      }
    };
  });

  app.get('/api/v2/mcp/oauth/grants', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const grants = (auth.user.workspace.mcpOAuthGrants ?? []).map(presentOAuthGrant);
    return { data: grants };
  });

  app.delete('/api/v2/mcp/oauth/grants/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Revoking OAuth 2.1 AI client grants requires a signed-in human browser session.'
      };
    }
    const { id } = req.params as { id: string };
    const nowIso = new Date().toISOString();
    const updated = await runAtomicUserMutation(repo, auth.user.userId, (fresh) => {
      const hit = (fresh.workspace.mcpOAuthGrants ?? []).find((g) => g.id === id);
      if (!hit) return { save: false, value: null };
      if (!hit.revokedAt) {
        hit.revokedAt = nowIso;
        hit.revokeReason = 'Revoked by account owner in Settings.';
        return { save: true, value: presentOAuthGrant(hit) };
      }
      return { save: false, value: presentOAuthGrant(hit) };
    });
    if (!updated?.value) {
      reply.code(404);
      return { error: 'OAuth grant not found.' };
    }
    return { ok: true, data: updated.value };
  });

  app.get('/mcp', async (req, reply) => {
    const accept = String(req.headers?.accept || '').toLowerCase();
    if (accept.includes('text/event-stream')) {
      reply.code(405);
      reply.header('Allow', 'POST, DELETE, OPTIONS');
      return {
        error: 'Stateless Streamable HTTP MCP server does not open standalone SSE streams. Send JSON-RPC 2.0 requests via POST /mcp.'
      };
    }
    const origin = getRequestOrigin(req) || 'https://voution.com';
    reply.header('Cache-Control', 'public, max-age=60');
    reply.header('MCP-Protocol-Version', SUPPORTED_MCP_PROTOCOL_VERSIONS[0]);
    return {
      server: MCP_SERVER_INFO,
      transport: 'streamable-http',
      stateless: true,
      protocolVersions: [...SUPPORTED_MCP_PROTOCOL_VERSIONS],
      endpoint: `${origin}/mcp`,
      openApiUrl: `${origin}/api/v2/openapi.json`,
      auth: {
        schemes: [
          'OAuth 2.1 Authorization Code + PKCE (S256) + Dynamic Client Registration',
          'Authorization: Bearer <VOUTION_API_TOKEN>',
          'X-Mc-Auth: <VOUTION_API_TOKEN>'
        ],
        oauth2: {
          resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource`,
          authorizationServerUrl: `${origin}/.well-known/oauth-authorization-server`,
          authorizationEndpoint: `${origin}/oauth/authorize`,
          tokenEndpoint: `${origin}/oauth/token`,
          registrationEndpoint: `${origin}/oauth/register`,
          revocationEndpoint: `${origin}/oauth/revoke`,
          pkce: 'S256'
        },
        settingsPath: '/user-settings/api'
      },
      toolsCount: MCP_TOOL_DEFINITIONS.length,
      promptsCount: MCP_PROMPTS.length,
      approvalModel: 'Strict 6-gate human-in-the-loop approval via My Tasks (browser session cookie required; zero self-approval).'
    };
  });

  app.post('/mcp', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo, { allowMcpOAuthToken: true });
    if (!auth) {
      const origin = getRequestOrigin(req) || 'https://voution.com';
      reply.header(
        'WWW-Authenticate',
        `Bearer realm="voution-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
      );
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message:
            'Authentication required. Authorize via OAuth 2.1 PKCE (/.well-known/oauth-protected-resource) or provide Authorization: Bearer <VOUTION_API_TOKEN> / X-Mc-Auth.'
        }
      };
    }
    const requestedProto =
      (req.headers?.['mcp-protocol-version'] as string | undefined) || undefined;
    const res = await handleMcpJsonRpc({
      repo,
      env: req.env,
      auth,
      body: req.body,
      reply,
      requestedProtocolVersion: requestedProto
    });
    reply.code(res.statusCode);
    reply.header('MCP-Protocol-Version', res.protocolVersion);
    reply.header('Cache-Control', 'no-store');
    if (res.body === null) {
      return '';
    }
    return res.body;
  });

  app.delete('/mcp', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { ok: true, stateless: true };
  });
}
