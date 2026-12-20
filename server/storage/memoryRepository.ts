import { migrateStoredFlows } from './flowMigration.js';
import { stepKey } from '../flowSteps.js';
import { referrerHostLabel } from '../services/referrerHost.js';
import { inferContentKind } from '../services/contentInsights.js';
import { mergePostRowPair, postInstant, postInventoryKeyOf, postLocalDate } from '../services/postInventory.js';
import {
  WEB_FACT_BUCKET_MS,
  factBucketOf,
  factsOfEvent,
  floorToFactBucketMs,
  resolveRetentionWindow
} from '../services/webEventFacts.js';
import { localDayFromSegments } from '../services/reportingDay.js';
import {
  UNKNOWN_COUNTRY_CODE,
  hasSourcePagePath,
  isBrandTrafficEvent,
  isWebClickEvent,
  isWebInteractionEvent,
  isWebPageviewEvent
} from '../services/webEventProducers.js';
import { COLLECT_DROP_RETENTION_DAYS, collectDropKey, collectDropPrefix, foldCollectDrops } from '../services/collectDrops.js';
import type { CollectDropDay } from '../types.js';
import {
  hashStoredToken,
  isNonAuthenticableApiToken,
  isStoredTokenHash,
  randomToken,
  sha256Hex,
  UNISSUED_API_TOKEN_PREFIX
} from '../security/crypto.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import {
  extractExposedAuthTokensFromUrl,
  sanitizeTelemetryPath,
  sanitizeTelemetryReferrer
} from '../services/trackerScript.js';
import {
  SavePreconditionError,
  WorkspaceConflictError,
  type AutoListScheduleIndexRow,
  type BrandIndexRow,
  type BrandMembershipRow,
  type DailyMetricPoint,
  type DeletedBrandAdminEntry,
  type EvolutionPostRow,
  type FlowContactStateRow,
  type FlowContactTransition,
  type FlowDedupeRecordRow,
  type FlowDeliveryReceiptRow,
  type InvitationRow,
  type InvoiceItem,
  type SaveUserOptions,
  type MaintenanceStepSummary,
  type MediaAssetRow,
  type NetworkKey,
  type OAuthCredentialRow,
  type OAuthStateRow,
  type PasswordResetRow,
  type PaymentOrderRow,
  type PendingFlowDeliveryRow,
  type PlatformGlobalMeta,
  type PlatformRepository,
  type PostInventoryDepth,
  type PruneSummary,
  type RateLimitResult,
  type RealtimeAggregation,
  type ScheduledPostIndexRow,
  type SessionRow,
  type UserAccountRow,
  type WebEventRow
} from '../types.js';

const DEFAULT_INVITATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface PlatformSnapshot {
  users: UserAccountRow[];
  sessions: SessionRow[];
  passwordResets: PasswordResetRow[];
  invitations: InvitationRow[];
  brandsIndex: BrandIndexRow[];
  publicSmartlinks: Array<{ slug: string; userId: number; blogId: number; linkId: string; updatedAt: string }>;
  smartLinkCounts?: Record<string, Record<string, number>>;
  publicStudioReports: Array<{ reportId: string; userId: number; blogId: number; updatedAt: string }>;
  webEvents: WebEventRow[];
  /** Additive facts of removed raw web events, keyed `${blogId}|${bucketIso}` (see webEventFacts.ts). */
  webEventFacts?: Record<string, { impressions: number; interactions: number; clicks: number }>;
  webHistoryRetainedFromIso?: string | null;
  /** Dedicated per-brand post inventory keyed `${blogId}|${network}|${postKey}` (#138). */
  postInventory?: Record<string, EvolutionPostRow>;
  oauthStates: OAuthStateRow[];
  oauthCredentials: OAuthCredentialRow[];
  mediaHolds?: Array<{ id: string; userId: number; size: number; expires: number }>;
  mediaAssets: MediaAssetRow[];
  paymentOrders: PaymentOrderRow[];
  couponRedemptions?: Array<{ orderId: string; couponCode: string; userId: number; createdAt: string }>;
  billingFulfillmentLocks?: Array<{ orderId: string; claimToken: string; claimedAt: string }>;
  dailyApiCounters?: Record<string, number>;
  scheduledPosts?: Array<ScheduledPostIndexRow & { claimToken: string | null; updatedAt: string }>;
  autolistSchedules?: AutoListScheduleIndexRow[];
  userPlanExpiries?: Array<{ userId: number; expiresAt: string }>;
  processedWebhookEvents?: Array<{ eventKey: string; network: NetworkKey; blogId: number; receivedAt: string }>;
  webhookEventCompletions?: Array<{ eventKey: string; completedAt: string }>;
  pendingFlowDeliveries?: PendingFlowDeliveryRow[];
  flowDeliveryReceipts?: FlowDeliveryReceiptRow[];
  flowDedupeRecords?: FlowDedupeRecordRow[];
  flowContactStates?: FlowContactStateRow[];
  brandMemberships?: BrandMembershipRow[];
  invoices?: InvoiceItem[];
  globalMeta: PlatformGlobalMeta;
}

export function createEmptySnapshot(): PlatformSnapshot {
  return {
    users: [],
    sessions: [],
    passwordResets: [],
    invitations: [],
    brandsIndex: [],
    publicSmartlinks: [],
    publicStudioReports: [],
    webEvents: [],
    oauthStates: [],
    oauthCredentials: [],
    mediaAssets: [],
    paymentOrders: [],
    couponRedemptions: [],
    billingFulfillmentLocks: [],
    dailyApiCounters: {},
    scheduledPosts: [],
    userPlanExpiries: [],
    processedWebhookEvents: [],
    brandMemberships: [],
    globalMeta: {
      coupons: [
        {
          id: 'cpn-launch',
          code: 'LAUNCH20',
          discountPct: 20,
          planTarget: 'STARTER',
          redemptions: 0,
          maxRedemptions: 250,
          active: true
        }
      ],
      invoices: [],
      featureFlags: {
        HIDE_HASHTAG_TRACKER: false,
        ENABLE_AI_TEXT: true,
        ENABLE_STUDIO: true,
        ENABLE_FLOWS: true,
        ENABLE_BACKOFFICE: true
      },
      apiCallsToday: 0,
      apiCallsDate: new Date().toISOString().slice(0, 10)
    }
  };
}

/** Raw web events kept in memory; older ones are materialised into facts, never silently dropped. */
const MEMORY_RAW_WEB_EVENT_LIMIT = 20000;

export class MemoryPlatformRepository implements PlatformRepository {
  driver: 'local-file' | 'memory' = 'memory';
  protected data: PlatformSnapshot;
  protected onMutate?: (snapshot: PlatformSnapshot) => Promise<void>;
  private persistLock: Promise<void> = Promise.resolve();
  private readonly rateLimits = new Map<string, { count: number; resetAtMs: number }>();
  private userIdSeq = 100000;
  private blogIdSeq = 900000;

  constructor(initial?: PlatformSnapshot, onMutate?: (snapshot: PlatformSnapshot) => Promise<void>) {
    this.data = initial ?? createEmptySnapshot();
    if (initial?.flowDedupeRecords?.length) {
      const rows = new Map(initial.pendingFlowDeliveries?.map((r) => [r.deliveryKey, r]));
      this.data.flowDedupeRecords = initial.flowDedupeRecords.map((record) => {
        const row = rows.get(record.deliveryKey);
        if (!row || record.state === 'SENT' || record.expiresAt) return record;
        if (row.status === 'AMBIGUOUS') return holdReservation(record, row.updatedAt);
        if (row.status !== 'SENT') return record;
        return { ...holdReservation(record, row.updatedAt), state: 'SENT', sentAt: row.updatedAt };
      });
    }
    this.onMutate = onMutate;
  }

  private async withPersistLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.persistLock;
    let release!: () => void;
    this.persistLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  protected async flushUnlocked(): Promise<void> {
    if (this.onMutate) {
      await this.onMutate(this.data);
    }
  }

  protected async flush(): Promise<void> {
    await this.withPersistLock(() => this.flushUnlocked());
  }

  async ensureReady(): Promise<void> {}

  async countUsers(): Promise<number> {
    await this.ensureReady();
    return this.data.users.length;
  }

  async listUsers() {
    await this.ensureReady();
    return this.data.users.map((u) => ({
      userId: u.userId,
      email: u.email,
      name: u.name,
      plan: u.plan,
      status: u.status,
      role: u.role,
      createdAt: u.createdAt
    }));
  }

  private cloneUser(hit: UserAccountRow): UserAccountRow {
    const copy = JSON.parse(JSON.stringify(hit)) as UserAccountRow;
    migrateStoredFlows(copy.workspace.flows);
    copy.version = typeof copy.version === 'number' && Number.isFinite(copy.version) ? copy.version : 0;
    if (copy.emailVerified) {
      copy.workspace.user.emailEverVerified = true;
    }
    return copy;
  }

  async getUserById(userId: number): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const hit = this.data.users.find((u) => u.userId === userId);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByEmail(email: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = email.trim().toLowerCase();
    const hit = this.data.users.find((u) => u.email.toLowerCase() === target);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByApiToken(apiToken: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = apiToken.trim();
    if (!target || isStoredTokenHash(target) || isNonAuthenticableApiToken(target)) {
      return null;
    }
    const hashed = await hashStoredToken(target);
    const hit = this.data.users.find((u) => u.apiToken === hashed || u.apiToken === target);
    return hit ? this.cloneUser(hit) : null;
  }

  async getUserByVerificationToken(token: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const target = token.trim();
    if (!target || isStoredTokenHash(target)) {
      return null;
    }
    const hashed = await hashStoredToken(target);
    const hit = this.data.users.find(
      (u) => u.verificationToken === hashed || u.verificationToken === target
    );
    return hit ? this.cloneUser(hit) : null;
  }

  async allocateIds(): Promise<{ userId: number; blogId: number }> {
    await this.ensureReady();
    const maxU = this.data.users.reduce((acc, u) => Math.max(acc, u.userId), this.userIdSeq);
    const maxB = this.data.brandsIndex.reduce((acc, b) => Math.max(acc, b.blogId), this.blogIdSeq);
    this.userIdSeq = maxU + 1;
    this.blogIdSeq = maxB + 1;
    return { userId: this.userIdSeq, blogId: this.blogIdSeq };
  }

  async allocateBlogId(): Promise<number> {
    await this.ensureReady();
    const maxB = this.data.brandsIndex.reduce((acc, b) => Math.max(acc, b.blogId), this.blogIdSeq);
    this.blogIdSeq = maxB + 1;
    return this.blogIdSeq;
  }

  async saveUser(user: UserAccountRow, options?: SaveUserOptions): Promise<void> {
    await this.ensureReady();
    const expectedVersion =
      typeof user.version === 'number' && Number.isFinite(user.version) ? user.version : 0;
    const now = new Date().toISOString();
    const copy: UserAccountRow = JSON.parse(JSON.stringify(user));
    copy.email = copy.email.trim().toLowerCase();
    copy.updatedAt = now;
    copy.apiToken = !copy.apiToken || !copy.apiToken.trim()
      ? `${UNISSUED_API_TOKEN_PREFIX}${copy.userId}:${randomToken('', 12)}`
      : isNonAuthenticableApiToken(copy.apiToken) || isStoredTokenHash(copy.apiToken)
        ? copy.apiToken.trim()
        : await hashStoredToken(copy.apiToken);
    copy.verificationToken = copy.verificationToken?.trim()
      ? isStoredTokenHash(copy.verificationToken)
        ? copy.verificationToken.trim()
        : await hashStoredToken(copy.verificationToken)
      : null;

    // Validate preconditions, CAS version, mutation, and durable flush inside persistLock so no
    // concurrent save or flush can serialize provisional uncommitted password-reset or user state.
    await this.withPersistLock(async () => {
      const checkNow = new Date().toISOString();
      const reqSessionHash = options?.requireActiveSessionHash?.trim() || '';
      if (reqSessionHash) {
        const activeSess = this.data.sessions.find(
          (s) => s.tokenHash === reqSessionHash && s.userId === copy.userId && s.expiresAt > checkNow
        );
        if (!activeSess) {
          throw new SavePreconditionError('SESSION_REVOKED', 'Session is no longer active.');
        }
      }
      const consumeResetHash = options?.consumePasswordResetTokenHash?.trim() || '';
      const resetHit = consumeResetHash
        ? this.data.passwordResets.find(
            (r) => r.tokenHash === consumeResetHash && r.userId === copy.userId && !r.used && r.expiresAt > checkNow
          )
        : undefined;
      if (consumeResetHash && !resetHit) {
        throw new SavePreconditionError('RESET_TOKEN_CONSUMED', 'Password reset token was already used or expired.');
      }
      const reqScheduleClaim = options?.requireScheduledPostClaim;
      if (reqScheduleClaim?.postId && reqScheduleClaim.claimToken) {
        const hasClaim = (this.data.scheduledPosts ?? []).some(
          (sp) =>
            sp.postId === reqScheduleClaim.postId &&
            sp.userId === copy.userId &&
            sp.claimToken === reqScheduleClaim.claimToken
        );
        if (!hasClaim) {
          throw new SavePreconditionError('SCHEDULE_CLAIM_LOST', 'Scheduled post publish claim is no longer held.');
        }
      }

      const pos = this.data.users.findIndex((u) => u.userId === copy.userId);
      if (this.data.users.some((u) => u.userId !== copy.userId && u.email.trim().toLowerCase() === copy.email)) {
        throw new Error('Email already registered.');
      }
      if (
        !isNonAuthenticableApiToken(copy.apiToken) &&
        this.data.users.some((u) => u.userId !== copy.userId && u.apiToken === copy.apiToken)
      ) {
        throw new Error('API token already assigned to another account.');
      }
      if (pos >= 0) {
        const currentVersion =
          typeof this.data.users[pos].version === 'number' && Number.isFinite(this.data.users[pos].version)
            ? this.data.users[pos].version!
            : 0;
        if (expectedVersion !== currentVersion) {
          throw new WorkspaceConflictError(user.userId);
        }
      } else if (expectedVersion !== 0) {
        throw new WorkspaceConflictError(user.userId);
      }

      // Snapshot ONLY this user's prior state so a failed durable snapshot write (e.g. disk error on
      // NodeFilePlatformRepository) rolls back cleanly before releasing persistLock.
      const prevUserRow = pos >= 0 ? this.data.users[pos] : null;
      const prevCallerVersion = user.version;
      const prevCallerUpdatedAt = user.updatedAt;
      const prevUserBrandsIndex = this.data.brandsIndex.filter((b) => b.userId === copy.userId);
      const prevUserSmartlinks = this.data.publicSmartlinks.filter((s) => s.userId === copy.userId);
      const prevUserStudioReports = this.data.publicStudioReports.filter((r) => r.userId === copy.userId);
      const prevUserAutolists = (this.data.autolistSchedules ?? []).filter((a) => a.userId === copy.userId);
      const prevUserScheduled = (this.data.scheduledPosts ?? []).filter(
        (sp) => sp.userId === copy.userId && sp.status !== 'PUBLISHING'
      );
      const prevUserExpiries = (this.data.userPlanExpiries ?? []).filter((e) => e.userId === copy.userId);
      const upsertCred =
        options?.upsertOAuthCredential && options.upsertOAuthCredential.userId === copy.userId
          ? { ...options.upsertOAuthCredential }
          : null;
      const disconnect = options?.disconnectCredential;
      const removedCred = disconnect && this.data.oauthCredentials.find(
        c => c.blogId === disconnect.blogId && c.network === disconnect.network
      );
      if (disconnect && ((removedCred?.updatedAt ?? null) !== disconnect.updatedAt ||
          (removedCred && removedCred.userId !== copy.userId))) {
        throw new WorkspaceConflictError(copy.userId);
      }
      const prevOAuthCred = upsertCred
        ? this.data.oauthCredentials.find(
            (c) => c.blogId === upsertCred.blogId && c.network === upsertCred.network
          ) ?? null
        : null;

      const prevUserResets = options?.deleteAllPasswordResetsForUser
        ? this.data.passwordResets.filter((r) => r.userId === copy.userId)
        : null;
      if (resetHit) {
        resetHit.used = true;
      }
      if (options?.deleteAllPasswordResetsForUser) {
        this.data.passwordResets = this.data.passwordResets.filter((r) => r.userId !== copy.userId);
      }

      const nextVersion = expectedVersion + 1;
      copy.version = nextVersion;
      copy.workspace.user.email = copy.email;
      copy.workspace.user.name = copy.name;
      copy.workspace.user.plan = copy.plan;
      copy.workspace.user.status = copy.status;
      copy.workspace.user.apiToken = '';
      copy.workspace.user.totpEnabled = copy.totpEnabled;
      copy.workspace.user.emailVerified = copy.emailVerified;
      if (copy.emailVerified) {
        copy.workspace.user.emailEverVerified = true;
      }
      copy.workspace.user.role = copy.role;

      for (const brand of copy.workspace.brands) {
        if (!brand.trackingKey) {
          brand.trackingKey = randomToken('bm_trk', 12);
        }
        const existingIdx = this.data.brandsIndex.findIndex((b) => b.blogId === brand.blogId);
        const idxRow: BrandIndexRow = {
          blogId: brand.blogId,
          userId: copy.userId,
          trackingKey: brand.trackingKey,
          domain: brand.websiteDomain || null,
          updatedAt: now
        };
        if (existingIdx >= 0) {
          if (this.data.brandsIndex[existingIdx].userId === copy.userId) {
            this.data.brandsIndex[existingIdx] = idxRow;
          }
        } else {
          this.data.brandsIndex.push(idxRow);
        }
      }

      this.data.publicSmartlinks = this.data.publicSmartlinks.filter((s) => s.userId !== copy.userId);
      for (const link of copy.workspace.smartLinks) {
        const normalizedSlug = link.slug.trim().toLowerCase();
        const takenByOther = this.data.publicSmartlinks.some(
          (s) => s.slug === normalizedSlug && s.userId !== copy.userId
        );
        if (takenByOther) continue;
        this.data.publicSmartlinks.push({
          slug: normalizedSlug,
          userId: copy.userId,
          blogId: link.blogId,
          linkId: link.id,
          updatedAt: now
        });
      }

      this.data.publicStudioReports = this.data.publicStudioReports.filter((r) => r.userId !== copy.userId);
      for (const rep of copy.workspace.studioReports) {
        if (rep.publicEnabled && rep.shareToken) {
          const takenByOther = this.data.publicStudioReports.some(
            (r) => r.reportId === rep.shareToken && r.userId !== copy.userId
          );
          if (takenByOther) continue;
          this.data.publicStudioReports.push({
            reportId: rep.shareToken,
            userId: copy.userId,
            blogId: rep.blogId,
            updatedAt: now
          });
        }
      }

      const activeBrands = new Set(
        copy.workspace.brands.filter((b) => !b.deleted).map((b) => b.blogId)
      );
      const brandTz = new Map<number, string>();
      for (const b of copy.workspace.brands) brandTz.set(b.blogId, b.timezone || 'UTC');

      // Sync autolistSchedules index ONLY for active brands
      if (!this.data.autolistSchedules) this.data.autolistSchedules = [];
      this.data.autolistSchedules = this.data.autolistSchedules.filter(
        (a) => a.userId !== copy.userId
      );
      for (const al of copy.workspace.autolists) {
        const entryCount = al.entries?.length ?? 0;
        if (!al.active || entryCount === 0 || !al.nextRunAt || !activeBrands.has(al.blogId)) continue;
        this.data.autolistSchedules.push({
          autolistId: al.id,
          userId: copy.userId,
          blogId: al.blogId,
          nextRunAt: al.nextRunAt
        });
      }

      if (pos >= 0) this.data.users[pos] = copy;
      else this.data.users.push(copy);

      if (removedCred) this.data.oauthCredentials = this.data.oauthCredentials.filter(c => c !== removedCred);
      if (upsertCred) {
        this.data.oauthCredentials = this.data.oauthCredentials.filter(
          (c) => !(c.blogId === upsertCred.blogId && c.network === upsertCred.network)
        );
        this.data.oauthCredentials.push(upsertCred);
      }

      // Sync scheduledPosts index ONLY for active brands (preserve active PUBLISHING claims and
      // RECONCILE_HOLD rows while the post remains SCHEDULED in plannerPosts).
      if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
      const scheduledActiveIds = new Set(
        copy.workspace.plannerPosts
          .filter((p) => p.status === 'SCHEDULED' && activeBrands.has(p.blogId))
          .map((p) => p.id)
      );
      const preservedIds = new Set(
        this.data.scheduledPosts
          .filter(
            (sp) =>
              sp.userId === copy.userId &&
              (sp.status === 'PUBLISHING' ||
                (sp.status === 'RECONCILE_HOLD' && scheduledActiveIds.has(sp.postId)))
          )
          .map((sp) => sp.postId)
      );
      this.data.scheduledPosts = this.data.scheduledPosts.filter(
        (sp) =>
          !(
            sp.userId === copy.userId &&
            sp.status !== 'PUBLISHING' &&
            !(sp.status === 'RECONCILE_HOLD' && scheduledActiveIds.has(sp.postId))
          )
      );
      for (const post of copy.workspace.plannerPosts) {
        if (post.status !== 'SCHEDULED' || preservedIds.has(post.id) || !activeBrands.has(post.blogId)) continue;
        const normalizedIso =
          zonedLocalToUtcIso(post.scheduledAt, brandTz.get(post.blogId) || 'UTC') ||
          post.scheduledAt;
        this.data.scheduledPosts.push({
          postId: post.id,
          userId: copy.userId,
          blogId: post.blogId,
          scheduledAt: normalizedIso,
          status: 'SCHEDULED',
          claimedAt: null,
          claimToken: null,
          updatedAt: now
        });
      }

      // Sync userPlanExpiries index
      if (!this.data.userPlanExpiries) this.data.userPlanExpiries = [];
      this.data.userPlanExpiries = this.data.userPlanExpiries.filter((e) => e.userId !== copy.userId);
      if (copy.role !== 'ADMIN' && copy.plan !== 'FREE' && copy.status === 'ACTIVE') {
        const expiresAt =
          copy.workspace.user.trialActive && copy.workspace.user.trialEndsAt
            ? copy.workspace.user.trialEndsAt
            : copy.workspace.user.validUntil || '2099-12-31T23:59:59.000Z';
        this.data.userPlanExpiries.push({ userId: copy.userId, expiresAt });
      }

      user.version = nextVersion;
      user.updatedAt = now;
      try {
        await this.flushUnlocked();
      } catch (flushErr) {
        // Durable snapshot write failed: revert ONLY this user's mutation, OAuth upsert, and reset
        // consumption BEFORE releasing persistLock so no other save ever captures provisional state.
        if (prevUserResets) {
          this.data.passwordResets = [
            ...this.data.passwordResets.filter((r) => r.userId !== copy.userId),
            ...prevUserResets
          ];
        }
        if (resetHit) {
          resetHit.used = false;
          // A prune that overlapped this save may have dropped the provisionally-used row; put it
          // back so the reset link stays retryable after the failed write.
          if (!this.data.passwordResets.includes(resetHit)) {
            this.data.passwordResets = this.data.passwordResets.filter(
              (r) => r.tokenHash !== resetHit.tokenHash
            );
            this.data.passwordResets.push(resetHit);
          }
        }
        if (removedCred) this.data.oauthCredentials.push(removedCred);
        if (upsertCred) {
          // Restore the previous credential ONLY when the provisional upsert is still the stored
          // row. Credential writes and deletes serialize on persistLock, so a different row (or
          // none) here is a state this save must not overwrite.
          const curCredIdx = this.data.oauthCredentials.indexOf(upsertCred);
          if (curCredIdx >= 0) {
            this.data.oauthCredentials.splice(curCredIdx, 1);
            if (prevOAuthCred) {
              this.data.oauthCredentials.push(prevOAuthCred);
            }
          }
        }
        const curIdx = this.data.users.findIndex((u) => u.userId === copy.userId);
        if (curIdx >= 0 && this.data.users[curIdx] === copy) {
          if (prevUserRow) {
            this.data.users[curIdx] = prevUserRow;
          } else {
            this.data.users.splice(curIdx, 1);
          }
          this.data.brandsIndex = [
            ...this.data.brandsIndex.filter((b) => b.userId !== copy.userId),
            ...prevUserBrandsIndex
          ];
          this.data.publicSmartlinks = [
            ...this.data.publicSmartlinks.filter((s) => s.userId !== copy.userId),
            ...prevUserSmartlinks
          ];
          this.data.publicStudioReports = [
            ...this.data.publicStudioReports.filter((r) => r.userId !== copy.userId),
            ...prevUserStudioReports
          ];
          if (this.data.autolistSchedules) {
            this.data.autolistSchedules = [
              ...this.data.autolistSchedules.filter((a) => a.userId !== copy.userId),
              ...prevUserAutolists
            ];
          }
          if (this.data.scheduledPosts) {
            this.data.scheduledPosts = [
              ...this.data.scheduledPosts.filter((sp) => !(sp.userId === copy.userId && sp.status !== 'PUBLISHING')),
              ...prevUserScheduled
            ];
          }
          if (this.data.userPlanExpiries) {
            this.data.userPlanExpiries = [
              ...this.data.userPlanExpiries.filter((e) => e.userId !== copy.userId),
              ...prevUserExpiries
            ];
          }
          user.version = prevCallerVersion;
          user.updatedAt = prevCallerUpdatedAt;
        }
        throw flushErr;
      }
    });
  }

  async createSession(session: SessionRow): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== session.tokenHash);
    this.data.sessions.push({ ...session });
    await this.flush();
  }

  async getSession(tokenHash: string): Promise<SessionRow | null> {
    await this.ensureReady();
    const hit = this.data.sessions.find((s) => s.tokenHash === tokenHash);
    if (!hit) return null;
    if (hit.expiresAt <= new Date().toISOString()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return { ...hit };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    await this.flush();
  }

  async deleteUserSessions(userId: number): Promise<void> {
    await this.ensureReady();
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    await this.flush();
  }

  async createPasswordReset(reset: PasswordResetRow): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      const prev = this.data.passwordResets;
      this.data.passwordResets = [
        ...prev.filter((r) => r.tokenHash !== reset.tokenHash),
        { ...reset }
      ];
      try {
        await this.flushUnlocked();
      } catch (err) {
        this.data.passwordResets = prev;
        throw err;
      }
    });
  }

  async getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null> {
    await this.ensureReady();
    const hit = this.data.passwordResets.find((r) => r.tokenHash === tokenHash);
    return hit ? { ...hit } : null;
  }

  async markPasswordResetUsed(tokenHash: string): Promise<void> {
    await this.ensureReady();
    const hit = this.data.passwordResets.find((r) => r.tokenHash === tokenHash);
    if (hit) {
      hit.used = true;
      await this.flush();
    }
  }

  async deleteUserPasswordResets(userId: number): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      const prevResets = this.data.passwordResets;
      const filtered = prevResets.filter((r) => r.userId !== userId);
      if (filtered.length !== prevResets.length) {
        this.data.passwordResets = filtered;
        try {
          await this.flushUnlocked();
        } catch (err) {
          this.data.passwordResets = prevResets;
          throw err;
        }
      }
    });
  }

  async createInvitation(inv: InvitationRow, memberId?: string): Promise<void> {
    await this.ensureReady();
    const storedToken = await hashStoredToken(inv.token);
    this.data.invitations = this.data.invitations.filter(
      (i) => i.token !== storedToken && i.token !== inv.token
    );
    this.data.invitations.push({
      ...inv,
      token: storedToken,
      email: inv.email.toLowerCase(),
      memberId: memberId ?? inv.memberId ?? null
    });
    await this.flush();
  }

  async getInvitation(token: string): Promise<InvitationRow | null> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const hit = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    return hit ? { ...hit, assignedBrands: [...hit.assignedBrands] } : null;
  }

  async claimInvitationAcceptance(
    token: string,
    maxAgeMs = DEFAULT_INVITATION_MAX_AGE_MS
  ): Promise<'claimed' | 'not_found' | 'already_accepted' | 'revoked' | 'expired' | 'in_progress'> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const hit = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    if (!hit) return 'not_found';
    if (hit.status === 'ACCEPTED') return 'already_accepted';
    if (hit.status === 'REVOKED') return 'revoked';
    if (hit.status === 'ACCEPTING') return 'in_progress';
    const cutoffIso = new Date(Date.now() - maxAgeMs).toISOString();
    if (hit.createdAt <= cutoffIso) return 'expired';
    hit.status = 'ACCEPTING';
    await this.flush();
    return 'claimed';
  }

  async releaseInvitationClaim(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const hit = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    if (hit && hit.status === 'ACCEPTING') {
      hit.status = 'PENDING';
      await this.flush();
    }
  }

  async markInvitationAccepted(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const hit = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    if (hit && (hit.status === 'PENDING' || hit.status === 'ACCEPTING')) {
      hit.status = 'ACCEPTED';
      await this.flush();
    }
  }

  async revokeInvitation(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const hit = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    if (hit && (hit.status === 'PENDING' || hit.status === 'ACCEPTING')) {
      hit.status = 'REVOKED';
      await this.flush();
    }
  }

  async revokeInvitationsForMember(
    ownerUserId: number,
    memberId: string,
    email: string
  ): Promise<number> {
    await this.ensureReady();
    const targetEmail = email.trim().toLowerCase();
    let count = 0;
    for (const inv of this.data.invitations) {
      if (inv.ownerUserId !== ownerUserId) continue;
      if (inv.status !== 'PENDING' && inv.status !== 'ACCEPTING') continue;
      if (inv.memberId === memberId || inv.email.toLowerCase() === targetEmail) {
        inv.status = 'REVOKED';
        count += 1;
      }
    }
    if (count > 0) await this.flush();
    return count;
  }

  async getBrandOwner(blogId: number): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const hit = this.data.brandsIndex.find((b) => b.blogId === blogId);
    return hit ? { ...hit } : null;
  }

  async getBrandByTrackingKey(trackingKey: string): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const hit = this.data.brandsIndex.find((b) => b.trackingKey === trackingKey);
    return hit ? { ...hit } : null;
  }

  async smartLinkCounts(userId: number, linkId: string, increment?: string) {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const key = userId + ':' + linkId;
      const counts = (this.data.smartLinkCounts ??= {})[key] ??= {};
      if (increment) {
        counts[increment] = (counts[increment] ?? 0) + 1;
        await this.flushUnlocked();
      }
      return new Map(Object.entries(counts));
    });
  }

  async getPublicSmartLinkOwner(slug: string) {
    await this.ensureReady();
    const target = slug.toLowerCase();
    const hit = this.data.publicSmartlinks.find((s) => s.slug === target);
    return hit ? { userId: hit.userId, blogId: hit.blogId, linkId: hit.linkId } : null;
  }

  async getPublicStudioReportOwner(reportId: string) {
    await this.ensureReady();
    const hit = this.data.publicStudioReports.find((r) => r.reportId === reportId);
    return hit ? { userId: hit.userId, blogId: hit.blogId } : null;
  }

  async insertWebEvent(ev: WebEventRow): Promise<void> {
    await this.ensureReady();
    this.data.webEvents.unshift({ ...ev });
    if (this.data.webEvents.length > MEMORY_RAW_WEB_EVENT_LIMIT) {
      // The raw list stays bounded, but an event leaving it is not forgotten: like age-based
      // retention, whole buckets are materialised into additive facts first (same rule as D1), so
      // one brand's history is not erased by other brands' traffic.
      const overflow = [...this.data.webEvents]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, this.data.webEvents.length - MEMORY_RAW_WEB_EVENT_LIMIT);
      const newestOverflow = overflow[overflow.length - 1];
      if (newestOverflow) {
        const windowEndIso = new Date(floorToFactBucketMs(Date.parse(newestOverflow.createdAt)) + WEB_FACT_BUCKET_MS).toISOString();
        this.materialiseWebEventsBefore(windowEndIso);
      }
    }
    await this.flush();
  }

  /** Moves every raw event before `windowEndIso` (bucket-aligned, exclusive) into additive facts. */
  private materialiseWebEventsBefore(windowEndIso: string): number {
    const facts = (this.data.webEventFacts ??= {});
    const kept: WebEventRow[] = [];
    let removed = 0;
    for (const ev of this.data.webEvents) {
      if (ev.createdAt >= windowEndIso) {
        kept.push(ev);
        continue;
      }
      removed += 1;
      if (!this.isExternalBrandWebEvent(ev)) continue;
      const key = `${ev.blogId}|${factBucketOf(ev.createdAt)}`;
      const add = factsOfEvent(ev);
      const cur = facts[key] ?? { impressions: 0, interactions: 0, clicks: 0 };
      cur.impressions += add.impressions;
      cur.interactions += add.interactions;
      cur.clicks += add.clicks;
      facts[key] = cur;
    }
    this.data.webEvents = kept;
    return removed;
  }

  async aggregateWebEventFacts(
    blogId: number,
    sinceIso: string,
    untilExclusiveIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<Array<{ date: string; impressions: number; interactions: number; clicks: number }>> {
    await this.ensureReady();
    const segments = daySegments?.length ? daySegments : [{ untilIso: null, offsetMinutes: 0 }];
    const since = factBucketOf(sinceIso);
    const prefix = `${blogId}|`;
    const days = new Map<string, { date: string; impressions: number; interactions: number; clicks: number }>();
    for (const [key, fact] of Object.entries(this.data.webEventFacts ?? {})) {
      if (!key.startsWith(prefix)) continue;
      const bucket = key.slice(prefix.length);
      if (bucket < since || bucket >= untilExclusiveIso) continue;
      const date = localDayFromSegments(bucket, segments);
      const cur = days.get(date) ?? { date, impressions: 0, interactions: 0, clicks: 0 };
      cur.impressions += fact.impressions;
      cur.interactions += fact.interactions;
      cur.clicks += fact.clicks;
      days.set(date, cur);
    }
    return Array.from(days.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  async getWebHistoryCoverage(): Promise<{ retainedFromIso: string | null }> {
    await this.ensureReady();
    return { retainedFromIso: this.data.webHistoryRetainedFromIso ?? null };
  }

  async upsertPostInventory(_userId: number, rows: EvolutionPostRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.ensureReady();
    const store = (this.data.postInventory ??= {});
    for (const row of rows) {
      const key = `${row.blogId}|${row.network}|${postInventoryKeyOf(row)}`;
      const prev = store[key];
      store[key] = prev ? mergePostRowPair(prev, { ...row }) : { ...row };
    }
    await this.flush();
  }

  async postInventoryDepth(blogId: number, network?: NetworkKey) {
    await this.ensureReady();
    const depth = new Map<string, PostInventoryDepth>();
    for (const row of Object.values(this.data.postInventory ?? {})) {
      if (row.blogId !== blogId || (network && row.network !== network)) continue;
      const key = `${row.network}:${row.accountId ?? ''}`;
      const instant = postInstant(row);
      const entry = depth.get(key) ?? { network: row.network, accountId: row.accountId ?? null, oldest: instant, count: 0 };
      entry.count++;
      if (instant < entry.oldest) entry.oldest = instant;
      depth.set(key, entry);
    }
    return [...depth.values()];
  }

  async earliestStoryDay(blogId: number, network: NetworkKey, timezone: string, accountId?: string) {
    await this.ensureReady();
    let oldest: string | null = null;
    for (const row of Object.values(this.data.postInventory ?? {})) {
      if (row.blogId !== blogId || row.network !== network) continue;
      if (accountId && row.accountId && row.accountId !== accountId) continue;
      if (inferContentKind(row) !== 'story') continue;
      const day = postLocalDate(row, timezone);
      if (day && (!oldest || day < oldest)) oldest = day;
    }
    return oldest;
  }

  async listPostInventory(
    blogId: number,
    options?: { network?: NetworkKey; sinceIso?: string; untilIso?: string; limit?: number; allPages?: boolean }
  ): Promise<EvolutionPostRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(2000, Math.floor(options?.limit ?? 1000)));
    const out: EvolutionPostRow[] = [];
    for (const row of Object.values(this.data.postInventory ?? {})) {
      if (row.blogId !== blogId) continue;
      if (options?.network && row.network !== options.network) continue;
      const instant = postInstant(row);
      if (options?.sinceIso && instant < options.sinceIso) continue;
      if (options?.untilIso && instant > options.untilIso) continue;
      out.push({ ...row });
    }
    out.sort((a, b) => {
      const left = [postInstant(a), a.network, postInventoryKeyOf(a)];
      const right = [postInstant(b), b.network, postInventoryKeyOf(b)];
      for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] < right[i] ? 1 : -1;
      return 0;
    });
    return options?.allPages ? out : out.slice(0, limit);
  }

  async insertWebEventOnce(ev: WebEventRow): Promise<boolean> {
    await this.ensureReady();
    if (this.data.webEvents.some((e) => e.id === ev.id)) return false;
    await this.insertWebEvent(ev);
    return true;
  }

  private isExternalBrandWebEvent(ev: WebEventRow): boolean {
    return isBrandTrafficEvent(ev);
  }

  async hasBrandWebEvents(blogId: number): Promise<boolean> {
    await this.ensureReady();
    return this.data.webEvents.some((e) => e.blogId === blogId && this.isExternalBrandWebEvent(e));
  }

  async listWebEventsSince(blogId: number, sinceIso: string, limit = 500): Promise<WebEventRow[]> {
    await this.ensureReady();
    return this.data.webEvents
      .filter((e) => e.blogId === blogId && e.createdAt >= sinceIso)
      .slice(0, limit);
  }

  async countBrandWebEvents(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    let count = 0;
    for (const ev of this.data.webEvents) {
      if (ev.blogId === blogId && ev.createdAt >= sinceIso && this.isExternalBrandWebEvent(ev)) count += 1;
    }
    return count;
  }

  async aggregateRealtimeWebEvents(
    blogId: number,
    since30mIso: string,
    since5mIso: string
  ): Promise<RealtimeAggregation> {
    await this.ensureReady();
    const activeSet5m = new Set<string>();
    const pageVisitors = new Map<string, Set<string>>();
    const referrerVisitors = new Map<string, Set<string>>();
    const countryVisitors = new Map<string, { country: string; code: string; set: Set<string> }>();
    let pageViewsLast30m = 0;

    for (const ev of this.data.webEvents) {
      if (ev.blogId !== blogId || ev.createdAt < since30mIso || !this.isExternalBrandWebEvent(ev)) continue;
      if (ev.createdAt >= since5mIso) {
        activeSet5m.add(ev.visitorId);
      }
      if (isWebPageviewEvent(ev)) {
        pageViewsLast30m += 1;
      }

      // Only a path that names the page the visitor was on can be an active page.
      if (hasSourcePagePath(ev)) {
        const p = ev.path || '/';
        if (!pageVisitors.has(p)) pageVisitors.set(p, new Set());
        pageVisitors.get(p)!.add(ev.visitorId);
      }

      let refLabel = 'Direct / None';
      const utm = ev.utmSource?.trim() || '';
      if (utm && utm.toLowerCase() !== 'direct') {
        refLabel = utm;
      } else if (ev.referrer?.trim()) {
        // Same host rule as the D1 query (see referrerHostLabel), so both stores bucket alike.
        refLabel = referrerHostLabel(ev.referrer) || 'Direct / None';
      }
      if (!referrerVisitors.has(refLabel)) referrerVisitors.set(refLabel, new Set());
      referrerVisitors.get(refLabel)!.add(ev.visitorId);

      const cCode = ev.countryCode || 'UN';
      const cName = ev.countryName || 'Unknown';
      if (!countryVisitors.has(cCode)) {
        countryVisitors.set(cCode, { country: cName, code: cCode, set: new Set() });
      }
      countryVisitors.get(cCode)!.set.add(ev.visitorId);
    }

    const topActivePages = Array.from(pageVisitors.entries())
      .map(([path, set]) => ({ path, visitors: set.size }))
      .sort((a, b) => b.visitors - a.visitors || a.path.localeCompare(b.path))
      .slice(0, 8);

    const topReferrers = Array.from(referrerVisitors.entries())
      .map(([source, set]) => ({ source, visitors: set.size }))
      // Ties in byte order, as the D1 query's ORDER BY does, so the eight-row cut keeps the same hosts.
      .sort((a, b) => b.visitors - a.visitors || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0))
      .slice(0, 8);

    // Cardinality is taken before the list is capped at eight rows.
    const activeCountries = Array.from(countryVisitors.keys()).filter((code) => code !== UNKNOWN_COUNTRY_CODE).length;
    const countries = Array.from(countryVisitors.values())
      .map((c) => ({ country: c.country, code: c.code, visitors: c.set.size }))
      .sort((a, b) => b.visitors - a.visitors || a.code.localeCompare(b.code))
      .slice(0, 8);

    return {
      activeVisitors: activeSet5m.size,
      pageViewsLast30m,
      topActivePages,
      topReferrers,
      countries,
      activeCountries
    };
  }

  async aggregateWebDailyMetrics(
    blogId: number,
    sinceIso: string,
    untilIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<DailyMetricPoint[]> {
    await this.ensureReady();
    const segments = daySegments?.length ? daySegments : [{ untilIso: null, offsetMinutes: 0 }];
    const dayVisitors = new Map<string, Set<string>>();
    const dayHits = new Map<string, { impressions: number; clicks: number; interactions: number }>();

    for (const ev of this.data.webEvents) {
      if (ev.blogId !== blogId || ev.createdAt < sinceIso || ev.createdAt > untilIso || !this.isExternalBrandWebEvent(ev)) {
        continue;
      }
      const d = localDayFromSegments(ev.createdAt, segments);
      if (!dayVisitors.has(d)) dayVisitors.set(d, new Set());
      dayVisitors.get(d)!.add(ev.visitorId);
      const cur = dayHits.get(d) ?? { impressions: 0, clicks: 0, interactions: 0 };
      if (isWebPageviewEvent(ev)) {
        cur.impressions += 1;
      }
      if (isWebClickEvent(ev)) cur.clicks += 1;
      if (isWebInteractionEvent(ev)) cur.interactions += 1;
      dayHits.set(d, cur);
    }

    return Array.from(dayHits.entries())
      .map(([date, stats]) => {
        const visitors = dayVisitors.get(date)?.size ?? 0;
        return {
          date,
          impressions: stats.impressions,
          reach: visitors,
          followers: visitors,
          interactions: stats.interactions,
          clicks: stats.clicks
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async listRecentBrandEvents(blogIds: number[], limit = 15): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const allowed = new Set(blogIds);
    return this.data.webEvents.filter((e) => allowed.has(e.blogId)).slice(0, limit);
  }

  async countUniqueVisitorsSince(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    const visitors = new Set<string>();
    for (const ev of this.data.webEvents) {
      if (ev.blogId === blogId && ev.createdAt >= sinceIso && this.isExternalBrandWebEvent(ev)) {
        visitors.add(ev.visitorId);
      }
    }
    return visitors.size;
  }

  async countUniqueVisitorsInRange(blogId: number, sinceIso: string, untilIso: string): Promise<number> {
    await this.ensureReady();
    const visitors = new Set<string>();
    for (const ev of this.data.webEvents) {
      if (
        ev.blogId === blogId &&
        ev.createdAt >= sinceIso &&
        ev.createdAt <= untilIso &&
        this.isExternalBrandWebEvent(ev)
      ) {
        visitors.add(ev.visitorId);
      }
    }
    return visitors.size;
  }

  async listVisitorEvents(blogIds: number[], visitorId: string, limit = 50): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    const allowed = new Set(blogIds);
    return this.data.webEvents
      .filter((e) => allowed.has(e.blogId) && e.visitorId === visitorId)
      .slice(0, limit);
  }

  async saveOAuthState(row: OAuthStateRow): Promise<void> {
    await this.ensureReady();
    this.data.oauthStates = this.data.oauthStates.filter((s) => s.state !== row.state);
    this.data.oauthStates.push({ ...row });
    await this.flush();
  }

  async consumeOAuthState(state: string): Promise<OAuthStateRow | null> {
    await this.ensureReady();
    const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const idx = this.data.oauthStates.findIndex((s) => s.state === state);
    if (idx === -1) return null;
    const [hit] = this.data.oauthStates.splice(idx, 1);
    await this.flush();
    if (hit.createdAt <= cutoffIso) return null;
    return hit;
  }

  async saveOAuthCredential(row: OAuthCredentialRow, expected?: OAuthCredentialRow): Promise<void> {
    await this.ensureReady();
    // Mutate and flush inside persistLock so this write is ordered after any in-flight saveUser
    // (whose failed-flush rollback would otherwise undo it) and is rolled back if its own flush fails.
    await this.withPersistLock(async () => {
      if (expected && !this.data.oauthCredentials.some(c => c.blogId === row.blogId &&
          c.network === row.network && c.userId === row.userId && c.accountId === expected.accountId &&
          c.accessToken === expected.accessToken && c.refreshToken === expected.refreshToken)) {
        throw new Error('Channel changed during refresh.');
      }
      const prev = this.data.oauthCredentials;
      this.data.oauthCredentials = prev.filter(
        (c) => !(c.blogId === row.blogId && c.network === row.network)
      );
      this.data.oauthCredentials.push({ ...row });
      try {
        await this.flushUnlocked();
      } catch (flushErr) {
        this.data.oauthCredentials = prev;
        throw flushErr;
      }
    });
  }

  async getOAuthCredential(blogId: number, network: NetworkKey): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const hit = this.data.oauthCredentials.find((c) => c.blogId === blogId && c.network === network);
      return hit ? { ...hit } : null;
    });
  }

  async listOAuthCredentialsByBlog(blogId: number): Promise<OAuthCredentialRow[]> {
    await this.ensureReady();
    return this.withPersistLock(async () => this.data.oauthCredentials
      .filter((c) => c.blogId === blogId)
      .map((c) => ({ ...c })));
  }

  async listStaleOAuthCredentials(
    cutoffIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<Array<{ userId: number; blogId: number; network: NetworkKey; updatedAt: string }>> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(20, Math.floor(options?.limit ?? 1)));
    return this.withPersistLock(async () => this.data.oauthCredentials
      .filter((c) => c.updatedAt <= cutoffIso && (options?.onlyUserId === undefined || c.userId === options.onlyUserId))
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, limit)
      .map((c) => ({ userId: c.userId, blogId: c.blogId, network: c.network, updatedAt: c.updatedAt })));
  }

  async touchOAuthCredentialSync(blogId: number, network: NetworkKey, syncedAtIso: string): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      const hit = this.data.oauthCredentials.find((c) => c.blogId === blogId && c.network === network);
      if (!hit) return;
      const previous = hit.updatedAt;
      hit.updatedAt = syncedAtIso;
      try {
        await this.flushUnlocked();
      } catch (error) {
        hit.updatedAt = previous;
        throw error;
      }
    });
  }

  async deleteOAuthCredential(blogId: number, network: NetworkKey): Promise<void> {
    await this.ensureReady();
    // Mutate and flush inside persistLock: a disconnect that overlaps a saveUser credential upsert
    // must run after that save settles, so its failed-flush rollback can never restore the
    // credential this call removed.
    await this.withPersistLock(async () => {
      const prev = this.data.oauthCredentials;
      this.data.oauthCredentials = prev.filter((c) => !(c.blogId === blogId && c.network === network));
      try {
        await this.flushUnlocked();
      } catch (flushErr) {
        this.data.oauthCredentials = prev;
        throw flushErr;
      }
    });
  }

  async findOAuthCredentialByAccountId(
    network: NetworkKey,
    accountId: string
  ): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const cleanId = accountId.trim();
    if (!cleanId) return null;
    return this.withPersistLock(async () => {
      const hit = this.data.oauthCredentials.find((c) => c.network === network && c.accountId === cleanId);
      return hit ? { ...hit } : null;
    });
  }

  async listReconciliationHolds(userId: number): Promise<string[]> {
    await this.ensureReady();
    return (this.data.scheduledPosts ?? [])
      .filter(row => row.userId === userId && row.status === 'RECONCILE_HOLD')
      .map(row => row.postId);
  }

  async listDueScheduledPosts(
    nowIso: string,
    options?: { onlyUserId?: number; staleSeconds?: number; limit?: number }
  ): Promise<ScheduledPostIndexRow[]> {
    await this.ensureReady();
    const staleSeconds = options?.staleSeconds ?? 120;
    const staleIso = new Date(Date.parse(nowIso) - staleSeconds * 1000).toISOString();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    return (this.data.scheduledPosts ?? [])
      .filter((row) => {
        if (typeof options?.onlyUserId === 'number' && row.userId !== options.onlyUserId) {
          return false;
        }
        if (row.scheduledAt > nowIso) return false;
        return (
          row.status === 'SCHEDULED' ||
          (row.status === 'PUBLISHING' && Boolean(row.claimedAt) && row.claimedAt! <= staleIso)
        );
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, limit)
      .map(({ claimToken: _ignored, updatedAt: _u, ...rest }) => ({ ...rest }));
  }

  async claimScheduledPost(postId: string, staleSeconds = 120, ownerId?: number): Promise<string | null> {
    await this.ensureReady();
    // Claims are taken, renewed and finalized under the same persist lock. A finalize whose flush
    // fails restores its own snapshot of the row; a claim changed outside the lock while that
    // flush was pending would be overwritten by the restore.
    return this.withPersistLock(async () => {
      if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
      const matches = this.data.scheduledPosts.filter(p => p.postId === postId && (ownerId === undefined || p.userId === ownerId));
      const row = matches.length === 1 ? matches[0] : null;
      if (!row) return null;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
      const claimable =
        row.status === 'SCHEDULED' ||
        (row.status === 'PUBLISHING' && Boolean(row.claimedAt) && row.claimedAt! <= staleIso);
      if (!claimable) return null;
      const prior = { ...row };
      const claimToken = row.userId + ':' + randomToken('pub', 16);
      row.status = 'PUBLISHING';
      row.claimedAt = nowIso;
      row.claimToken = claimToken;
      row.updatedAt = nowIso;
      try {
        await this.flushUnlocked();
      } catch (error) {
        Object.assign(row, prior);
        throw error;
      }
      return claimToken;
    });
  }

  async renewPublishClaim(postId: string, claimToken: string): Promise<boolean> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const row = this.data.scheduledPosts?.find((post) =>
        post.postId === postId && post.claimToken === claimToken && post.status === 'PUBLISHING'
      );
      if (!row) return false;
      const prior = { ...row };
      row.claimedAt = row.updatedAt = new Date().toISOString();
      try {
        await this.flushUnlocked();
      } catch (error) {
        Object.assign(row, prior);
        throw error;
      }
      return true;
    });
  }

  async claimManualPostPublish(params: {
    postId: string;
    userId: number;
    blogId: number;
    scheduledAt: string;
    staleSeconds?: number;
  }): Promise<string | null> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
      const scheduledPosts = this.data.scheduledPosts;
      const staleSeconds = params.staleSeconds ?? 120;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();

      const existing = scheduledPosts.find((p) => p.postId === params.postId && p.userId === params.userId);
      if (existing?.status === 'PUBLISHED' || existing?.status === 'RECONCILE_HOLD') return null;
      if (existing?.status === 'PUBLISHING' && existing.claimedAt && existing.claimedAt > staleIso) return null;
      const row = existing ?? {
        postId: params.postId,
        userId: params.userId,
        blogId: params.blogId,
        scheduledAt: params.scheduledAt,
        status: 'FAILED' as const,
        claimedAt: null,
        claimToken: null,
        updatedAt: nowIso
      };
      const prior = existing ? { ...existing } : null;
      if (!existing) scheduledPosts.push(row);
      const claimToken = row.userId + ':' + randomToken('pub', 16);
      row.status = 'PUBLISHING';
      row.claimedAt = nowIso;
      row.claimToken = claimToken;
      row.updatedAt = nowIso;
      try {
        await this.flushUnlocked();
      } catch (error) {
        if (prior) Object.assign(row, prior);
        else {
          const at = scheduledPosts.indexOf(row);
          if (at >= 0) scheduledPosts.splice(at, 1);
        }
        throw error;
      }
      return claimToken;
    });
  }

  async finalizeScheduledPost(
    postId: string,
    claimToken: string,
    finalStatus: 'PUBLISHED' | 'FAILED' | 'SCHEDULED' | 'RECONCILE_HOLD',
    rescheduleAtIso?: string,
    expectedWorkspaceVersion?: number
  ): Promise<boolean> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const row = (this.data.scheduledPosts ?? []).find(
        (p) => p.postId === postId && p.claimToken === claimToken
      );
      if (!row) return false;
      if (expectedWorkspaceVersion !== undefined) {
        const version = this.data.users.find((u) => u.userId === row.userId)?.version ?? 0;
        if (version !== expectedWorkspaceVersion) return false;
      }
      const prior = { ...row };
      row.status = finalStatus;
      if (finalStatus === 'SCHEDULED' && rescheduleAtIso) {
        row.scheduledAt = rescheduleAtIso;
        row.claimedAt = null;
      }
      row.claimToken = null;
      row.updatedAt = new Date().toISOString();
      try {
        await this.flushUnlocked();
      } catch (error) {
        Object.assign(row, prior);
        throw error;
      }
      return true;
    });
  }

  async releaseScheduledPostClaimFromCommittedPost(
    postId: string,
    claimToken: string
  ): Promise<'PUBLISHED' | 'FAILED' | 'SCHEDULED' | null> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const row = (this.data.scheduledPosts ?? []).find(
        (p) => p.postId === postId && p.claimToken === claimToken
      );
      if (!row) return null;
      // Read under the same lock that workspace saves commit under.
      const committed = this.data.users
        .find((u) => u.userId === row.userId)
        ?.workspace.plannerPosts?.find((p) => p.id === postId);
      const finalStatus =
        committed?.status === 'SCHEDULED' ? 'SCHEDULED' : committed?.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED';
      const prior = { ...row };
      row.status = finalStatus;
      row.claimedAt = null;
      row.claimToken = null;
      row.updatedAt = new Date().toISOString();
      try {
        await this.flushUnlocked();
      } catch (error) {
        Object.assign(row, prior);
        throw error;
      }
      return finalStatus;
    });
  }

  async listDueAutoLists(
    nowIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<AutoListScheduleIndexRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    return (this.data.autolistSchedules ?? [])
      .filter((row) => {
        if (typeof options?.onlyUserId === 'number' && row.userId !== options.onlyUserId) {
          return false;
        }
        return row.nextRunAt <= nowIso;
      })
      .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async listExpiredPlanUserIds(nowIso: string, onlyUserId?: number): Promise<number[]> {
    await this.ensureReady();
    return (this.data.userPlanExpiries ?? [])
      .filter((e) => {
        if (typeof onlyUserId === 'number' && e.userId !== onlyUserId) return false;
        return e.expiresAt <= nowIso;
      })
      .slice(0, 100)
      .map((e) => e.userId);
  }

  async claimWebhookEvent(
    eventKey: string,
    network: NetworkKey,
    blogId: number,
    staleSeconds = 60
  ): Promise<boolean> {
    await this.ensureReady();
    if (!this.data.processedWebhookEvents) this.data.processedWebhookEvents = [];
    if (!this.data.webhookEventCompletions) this.data.webhookEventCompletions = [];
    if (this.data.webhookEventCompletions.some((c) => c.eventKey === eventKey)) {
      return false;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    this.data.processedWebhookEvents = this.data.processedWebhookEvents.filter(
      (e) => !(e.eventKey === eventKey && e.receivedAt <= staleIso)
    );
    if (this.data.processedWebhookEvents.some((e) => e.eventKey === eventKey)) {
      return false;
    }
    this.data.processedWebhookEvents.push({
      eventKey,
      network,
      blogId,
      receivedAt: nowIso
    });
    await this.flush();
    return true;
  }

  async completeWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    if (!this.data.webhookEventCompletions) this.data.webhookEventCompletions = [];
    if (!this.data.webhookEventCompletions.some((c) => c.eventKey === eventKey)) {
      this.data.webhookEventCompletions.push({
        eventKey,
        completedAt: new Date().toISOString()
      });
      await this.flush();
    }
  }

  async releaseWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    if (!this.data.processedWebhookEvents) return;
    if ((this.data.webhookEventCompletions ?? []).some((c) => c.eventKey === eventKey)) {
      return;
    }
    const before = this.data.processedWebhookEvents.length;
    this.data.processedWebhookEvents = this.data.processedWebhookEvents.filter(
      (e) => e.eventKey !== eventKey
    );
    if (this.data.processedWebhookEvents.length !== before) {
      await this.flush();
    }
  }

  async enqueueFlowDeliveries(rows: PendingFlowDeliveryRow[]): Promise<number> {
    const res = await this.enqueueFlowDeliveriesAtomic(rows);
    return res.enqueuedKeys.length;
  }

  async enqueueFlowDeliveriesAtomic(
    rows: PendingFlowDeliveryRow[], options?: { requireLiveBrand: boolean }
  ): Promise<{ enqueuedKeys: string[]; skippedDedupeKeys: string[] }> {
    await this.ensureReady();
    if (rows.length === 0) return { enqueuedKeys: [], skippedDedupeKeys: [] };
    return this.withPersistLock(async () => {
      const deliveries = [...(this.data.pendingFlowDeliveries ?? [])];
      let records = [...(this.data.flowDedupeRecords ?? [])];
      const fallbackIso = new Date().toISOString();
      const enqueuedKeys: string[] = [];
      const skippedDedupeKeys: string[] = [];
      let mutated = false;

      for (const r of rows) {
        if (options?.requireLiveBrand && !this.data.users.some((u) =>
          u.userId === r.userId && u.status === 'ACTIVE' &&
          u.workspace.brands.some((b) => b.blogId === r.blogId && !b.deleted))) {
          skippedDedupeKeys.push(r.deliveryKey);
          continue;
        }
        const createdAt = r.createdAt || fallbackIso;
        const cooldownMinutes =
          typeof r.cooldownMinutes === 'number' && Number.isFinite(r.cooldownMinutes)
            ? Math.max(0, Math.round(r.cooldownMinutes))
            : 0;
        if (deliveries.some((d) => d.deliveryKey === r.deliveryKey)) {
          enqueuedKeys.push(r.deliveryKey);
          continue;
        }
        if (r.dedupeKey) {
          const current = this.data.flowContactStates?.find((s) =>
            s.flowId === r.flowId && s.blogId === r.blogId && s.network === r.network &&
            s.senderId === r.senderId && s.stage !== 'completed' && s.expiresAt > createdAt);
          const continuation = r.dedupeKey.startsWith('step:');
          if (continuation && (!current || stepKey(current) !== r.dedupeKey)) {
            skippedDedupeKeys.push(r.deliveryKey);
            continue;
          }
          const restart = !continuation && current && current.postId === (r.postId ?? null) &&
            current.flowRevision !== r.flowRevision;
          records = records.filter(
            (d) => !(d.flowId === r.flowId && d.dedupeKey === r.dedupeKey && d.state !== 'PENDING' &&
              ((restart && d.state === 'SENT') || (d.expiresAt !== null && d.expiresAt <= createdAt)))
          );
          const existingRes = records.find(
            (d) => d.flowId === r.flowId && d.dedupeKey === r.dedupeKey
          );
          if (existingRes && existingRes.deliveryKey !== r.deliveryKey) {
            skippedDedupeKeys.push(r.deliveryKey);
            continue;
          }
          if (!existingRes) {
            records.push({
              flowId: r.flowId,
              dedupeKey: r.dedupeKey,
              deliveryKey: r.deliveryKey,
              state: 'PENDING',
              cooldownMinutes: continuation ? 1440 : cooldownMinutes,
              reservedAt: createdAt,
              sentAt: null,
              expiresAt: null
            });
            mutated = true;
          }
        }

        deliveries.push({
          ...r,
          structuredPayload: r.structuredPayload ? structuredClone(r.structuredPayload) : null,
          cooldownMinutes,
          status: 'PENDING',
          attempts: 0,
          lastError: null,
          claimedAt: null
        });
        mutated = true;
        enqueuedKeys.push(r.deliveryKey);
      }
      if (mutated) {
        // Publish both arrays only after the local-file snapshot has been renamed successfully.
        const staged = { pendingFlowDeliveries: deliveries, flowDedupeRecords: records };
        await this.commitFlowChanges(staged);
      }
      return { enqueuedKeys, skippedDedupeKeys };
    });
  }

  async listActiveFlowDedupeKeys(flowIds: string[], dedupeKey: string, nowIso: string): Promise<string[]> {
    await this.ensureReady();
    if (flowIds.length === 0 || !dedupeKey) return [];
    const set = new Set(flowIds);
    return (this.data.flowDedupeRecords ?? [])
      .filter(
        (d) =>
          d.dedupeKey === dedupeKey &&
          set.has(d.flowId) &&
          (d.state === 'PENDING' || d.expiresAt === null || d.expiresAt > nowIso)
      )
      .map((d) => d.flowId);
  }

  // Call only while holding persistLock. Failed writes leave the live arrays untouched.
  private async commitFlowChanges(changes: Pick<PlatformSnapshot,
    'pendingFlowDeliveries' | 'flowDedupeRecords' | 'flowContactStates' | 'flowDeliveryReceipts'
  >): Promise<void> {
    await this.onMutate?.({ ...this.data, ...changes });
    Object.assign(this.data, changes);
  }

  async upsertFlowContactState(row: FlowContactStateRow, sourceDeliveryKey: string): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      if (!this.data.pendingFlowDeliveries?.some((d) => d.deliveryKey === sourceDeliveryKey)) return;
      if (this.data.flowContactStates?.some((s) => s.blogId === row.blogId && s.network === row.network &&
        s.senderId === row.senderId && s.flowId === row.flowId && s.updatedAt >= row.updatedAt)) return;
      const states = (this.data.flowContactStates ?? []).filter((s) =>
        s.blogId !== row.blogId || s.network !== row.network ||
        s.senderId !== row.senderId || s.flowId !== row.flowId);
      await this.commitFlowChanges({ flowContactStates: [...states, { ...row }] });
    });
  }

  async listRecentContactDeliveries(
    blogId: number, network: NetworkKey, senderId: string, since: string
  ): Promise<PendingFlowDeliveryRow[]> {
    await this.ensureReady();
    return (this.data.pendingFlowDeliveries ?? []).filter((row) =>
      row.blogId === blogId && row.network === network && row.senderId === senderId &&
      row.updatedAt > since && ['SENDING', 'AMBIGUOUS', 'SENT'].includes(row.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }

  async listFlowContactStates(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    nowIso: string
  ): Promise<FlowContactStateRow[]> {
    await this.ensureReady();
    if (!senderId) return [];
    return (this.data.flowContactStates ?? [])
      .filter(
        (s) =>
          s.blogId === blogId &&
          s.network === network &&
          s.senderId === senderId && s.stage !== 'completed' &&
          s.expiresAt > nowIso
      )
      .map((s) => ({ ...s }));
  }

  private async removeFlowState(
    removeState: (state: FlowContactStateRow) => boolean,
    removeRecord: (record: FlowDedupeRecordRow) => boolean = () => false
  ): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      const states = this.data.flowContactStates ?? [];
      const records = this.data.flowDedupeRecords ?? [];
      const flowContactStates = states.filter((s) => !removeState(s));
      const flowDedupeRecords = records.filter((r) => !removeRecord(r));
      if (states.length !== flowContactStates.length || records.length !== flowDedupeRecords.length) {
        await this.commitFlowChanges({ flowContactStates, flowDedupeRecords });
      }
    });
  }

  async deleteFlowContactState(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    flowId: string
  ): Promise<void> {
    await this.removeFlowState((s) =>
      s.blogId === blogId && s.network === network && s.senderId === senderId && s.flowId === flowId);
  }

  async deleteFlowStateForFlow(flowId: string): Promise<void> {
    await this.removeFlowState((s) => s.flowId === flowId, (r) => r.flowId === flowId);
  }

  async listDueFlowDeliveries(
    nowIso: string,
    options?: { deliveryKeys?: string[]; onlyUserId?: number; limit?: number; staleSeconds?: number }
  ): Promise<PendingFlowDeliveryRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    const keySet = options?.deliveryKeys?.length ? new Set(options.deliveryKeys) : null;
    return (this.data.pendingFlowDeliveries ?? [])
      .filter((d) => {
        if (typeof options?.onlyUserId === 'number' && d.userId !== options.onlyUserId) return false;
        if (keySet && !keySet.has(d.deliveryKey)) return false;
        return (d.status === 'PENDING' || d.status === 'FAILED') && d.nextRetryAt <= nowIso;
      })
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }

  private async updateFlowDeliveries(
    matches: (row: PendingFlowDeliveryRow) => boolean,
    patch: Partial<PendingFlowDeliveryRow>,
    releasePending = false
  ): Promise<number> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const keys = new Set<string>();
      const updatedAt = new Date().toISOString();
      const pendingFlowDeliveries = (this.data.pendingFlowDeliveries ?? []).map((row) => {
        if (!matches(row)) return row;
        keys.add(row.deliveryKey);
        const next = { ...row, ...patch, updatedAt };
        if (patch.status === 'SENDING') next.claimedAt = updatedAt;
        if (patch.status === 'FAILED' || patch.status === 'EXHAUSTED') next.attempts += 1;
        return next;
      });
      if (!keys.size) return 0;
      let flowDedupeRecords = this.data.flowDedupeRecords ?? [];
      if (releasePending) {
        flowDedupeRecords = flowDedupeRecords.filter((r) => r.state !== 'PENDING' || !keys.has(r.deliveryKey));
      } else if (patch.status === 'AMBIGUOUS') {
        flowDedupeRecords = flowDedupeRecords.map((r) =>
          keys.has(r.deliveryKey) ? holdReservation(r, updatedAt) : r);
      }
      await this.commitFlowChanges({ pendingFlowDeliveries, flowDedupeRecords });
      return keys.size;
    });
  }

  async claimFlowDelivery(deliveryKey: string, _staleSeconds = 90): Promise<boolean> {
    const count = await this.updateFlowDeliveries(
      (d) => d.deliveryKey === deliveryKey && (d.status === 'PENDING' || d.status === 'FAILED'),
      { status: 'SENDING' }
    );
    return count > 0;
  }

  async completeFlowDelivery(deliveryKey: string): Promise<void> {
    await this.updateFlowDeliveries((d) => d.deliveryKey === deliveryKey,
      { status: 'SENT', claimedAt: null, lastError: null });
  }

  async recordFlowDeliverySent(params: {
    transition?: FlowContactTransition;
    deliveryKey: string;
    providerMessageId?: string;
    deliveryDetail: string;
    deliveredText?: string;
    sentAt: string;
  }): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      if (!this.data.pendingFlowDeliveries?.some((row) => row.deliveryKey === params.deliveryKey)) return;
      const receipts = this.data.flowDeliveryReceipts ?? [];
      const existing = receipts.find((r) => r.deliveryKey === params.deliveryKey);
      if (existing) return;
      const nextReceipts = [...receipts, {
        deliveryKey: params.deliveryKey,
        providerMessageId: params.providerMessageId ?? null,
        deliveryDetail: params.deliveryDetail.slice(0, 500),
        deliveredText: params.deliveredText ?? null,
        inboxRecorded: false,
        sentAt: params.sentAt
      }];
      let states = this.data.flowContactStates ?? [];
      if (params.transition) {
        const { state, expectedKey, clear } = params.transition;
        const current = states.find((s) => s.blogId === state.blogId && s.network === state.network &&
          s.senderId === state.senderId && s.flowId === state.flowId);
        const matches = expectedKey ? current && stepKey(current) === expectedKey :
          !current || (current.updatedAt < state.updatedAt && (!clear || current.postId === state.postId));
        if (matches) {
          states = states.filter((s) => s !== current);
          // Retain the ordering watermark without exposing a resumable step.
          states.push(clear ? { ...state, stage: 'completed', fallbackKeyword: null } : state);
        }
      }
      const deliveries = (this.data.pendingFlowDeliveries ?? []).map((r) => r.deliveryKey === params.deliveryKey ? { ...r } : r);
      const records = (this.data.flowDedupeRecords ?? []).map((r) => r.deliveryKey === params.deliveryKey ? { ...r } : r);
      const hit = deliveries.find((d) => d.deliveryKey === params.deliveryKey);
      if (hit) {
        hit.status = 'SENT';
        hit.claimedAt = null;
        hit.lastError = null;
        hit.updatedAt = params.sentAt;
      }
      const dedupeHit = records.find((d) => d.deliveryKey === params.deliveryKey);
      if (dedupeHit) {
        dedupeHit.state = 'SENT';
        dedupeHit.sentAt = params.sentAt;
        const sentMs = Date.parse(params.sentAt);
        dedupeHit.expiresAt =
          dedupeHit.cooldownMinutes > 0 && Number.isFinite(sentMs)
            ? new Date(sentMs + dedupeHit.cooldownMinutes * 60_000).toISOString()
            : null;
      }
      const staged = { pendingFlowDeliveries: deliveries, flowDedupeRecords: records,
        flowDeliveryReceipts: nextReceipts, flowContactStates: states };
      await this.commitFlowChanges(staged);
    });
  }

  async markFlowDeliveryInboxRecorded(deliveryKey: string): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      const receipts = this.data.flowDeliveryReceipts ?? [];
      const hit = receipts.find((r) => r.deliveryKey === deliveryKey);
      if (!hit || hit.inboxRecorded) return;
      await this.commitFlowChanges({
        flowDeliveryReceipts: receipts.map((r) => r === hit ? { ...r, inboxRecorded: true } : r)
      });
    });
  }

  async listUnrecordedFlowReceipts(options?: {
    onlyUserId?: number;
    limit?: number;
  }): Promise<Array<{ delivery: PendingFlowDeliveryRow; receipt: FlowDeliveryReceiptRow }>> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    const deliveriesByKey = new Map(
      (this.data.pendingFlowDeliveries ?? []).map((d) => [d.deliveryKey, d])
    );
    const out: Array<{ delivery: PendingFlowDeliveryRow; receipt: FlowDeliveryReceiptRow }> = [];
    for (const r of this.data.flowDeliveryReceipts ?? []) {
      if (r.inboxRecorded) continue;
      const d = deliveriesByKey.get(r.deliveryKey);
      if (!d) continue;
      if (typeof options?.onlyUserId === 'number' && d.userId !== options.onlyUserId) continue;
      out.push({ delivery: { ...d }, receipt: { ...r } });
      if (out.length >= limit) break;
    }
    return out;
  }

  async reconcileStaleFlowDeliveries(
    staleIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<{ markedAmbiguous: PendingFlowDeliveryRow[]; recoveredSent: number }> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
      const receiptKeys = new Set((this.data.flowDeliveryReceipts ?? []).map((r) => r.deliveryKey));
      const nowIso = new Date().toISOString();
      const ambiguousReason =
        'Previous outbound send expired in-flight before confirmation; held in AMBIGUOUS state for reconciliation instead of resending.';
      const markedAmbiguous: PendingFlowDeliveryRow[] = [];
      let recoveredSent = 0;
      let count = 0;

      const pendingFlowDeliveries = [...(this.data.pendingFlowDeliveries ?? [])];
      for (const [index, row] of pendingFlowDeliveries.entries()) {
        if (count >= limit) break;
        if (typeof options?.onlyUserId === 'number' && row.userId !== options.onlyUserId) continue;
        if (row.status !== 'SENDING' || !row.claimedAt || row.claimedAt > staleIso) continue;
        const d = { ...row };
        pendingFlowDeliveries[index] = d;
        count += 1;
        if (receiptKeys.has(d.deliveryKey)) {
          d.status = 'SENT';
          d.claimedAt = null;
          d.lastError = null;
          d.updatedAt = nowIso;
          recoveredSent += 1;
        } else {
          d.status = 'AMBIGUOUS';
          d.claimedAt = null;
          d.lastError = ambiguousReason;
          d.updatedAt = nowIso;
          markedAmbiguous.push({ ...d });
        }
      }
      if (count > 0) {
        const held = new Set(markedAmbiguous.map((row) => row.deliveryKey));
        const flowDedupeRecords = (this.data.flowDedupeRecords ?? []).map((r) =>
          held.has(r.deliveryKey) ? holdReservation(r, nowIso) : r);
        await this.commitFlowChanges({ pendingFlowDeliveries, flowDedupeRecords });
      }
      return { markedAmbiguous, recoveredSent };
    });
  }

  async getFlowDeliveryReceipt(deliveryKey: string): Promise<FlowDeliveryReceiptRow | null> {
    await this.ensureReady();
    return this.data.flowDeliveryReceipts?.find((r) => r.deliveryKey === deliveryKey) ?? null;
  }

  async markFlowDeliveryAmbiguous(deliveryKey: string, reason: string): Promise<void> {
    await this.updateFlowDeliveries(
      (d) => d.deliveryKey === deliveryKey && d.status !== 'SENT',
      { status: 'AMBIGUOUS', claimedAt: null, lastError: reason.slice(0, 500) }
    );
  }

  async cancelFlowDelivery(deliveryKey: string, reason: string): Promise<void> {
    await this.updateFlowDeliveries(
      (d) => d.deliveryKey === deliveryKey && d.status !== 'SENT' && d.status !== 'CANCELLED',
      { status: 'CANCELLED', claimedAt: null, lastError: reason.slice(0, 500) },
      true
    );
  }

  async cancelPendingFlowDeliveries(filter: {
    userId: number;
    blogId?: number;
    flowId?: string;
    reason: string;
  }): Promise<number> {
    return this.updateFlowDeliveries(
      (d) => d.userId === filter.userId && (d.status === 'PENDING' || d.status === 'FAILED') &&
        (filter.blogId === undefined || d.blogId === filter.blogId) && (!filter.flowId || d.flowId === filter.flowId),
      { status: 'CANCELLED', claimedAt: null, lastError: filter.reason.slice(0, 500) },
      true
    );
  }

  async failFlowDelivery(
    deliveryKey: string,
    error: string,
    nextRetryAt: string,
    exhausted: boolean,
    releaseDedupe = false
  ): Promise<void> {
    await this.updateFlowDeliveries(
      (d) => d.deliveryKey === deliveryKey && d.status !== 'SENT' && d.status !== 'CANCELLED' && d.status !== 'AMBIGUOUS',
      { status: exhausted ? 'EXHAUSTED' : 'FAILED', lastError: error.slice(0, 500), nextRetryAt, claimedAt: null },
      exhausted || releaseDedupe
    );
  }

  async listAllDeletedBrands(): Promise<DeletedBrandAdminEntry[]> {
    await this.ensureReady();
    const out: DeletedBrandAdminEntry[] = [];
    for (const u of this.data.users) {
      for (const b of u.workspace.brands) {
        if (b.deleted) {
          out.push({
            ...JSON.parse(JSON.stringify(b)),
            ownerUserId: u.userId,
            ownerEmail: u.email,
            ownerName: u.name
          });
        }
      }
    }
    return out;
  }

  async runMaintenanceStep(): Promise<MaintenanceStepSummary> {
    const idx = await this.backfillDerivedIndexes();
    const scrub = await this.scrubHistoricalTelemetry();
    return {
      pending: false,
      completed: true,
      scheduledPostsIndexed: idx.scheduledPosts,
      autolistsIndexed: idx.autolists,
      scrubbedWebEvents: scrub.scrubbedWebEvents,
      scrubbedWorkspaces: scrub.scrubbedWorkspaces,
      invalidatedTokens: scrub.invalidatedTokens,
      pendingInvalidationsRemaining: 0
    };
  }

  async grantBrandMemberships(rows: BrandMembershipRow[]): Promise<void> {
    await this.ensureReady();
    if (!this.data.brandMemberships) this.data.brandMemberships = [];
    for (const row of rows) {
      const idx = this.data.brandMemberships.findIndex(
        (m) => m.userId === row.userId && m.blogId === row.blogId
      );
      if (idx >= 0) this.data.brandMemberships[idx] = { ...row };
      else this.data.brandMemberships.push({ ...row });
    }
    await this.flush();
  }

  async grantBrandMembershipsAndMarkAccepted(
    token: string,
    rows: BrandMembershipRow[]
  ): Promise<boolean> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const inv = this.data.invitations.find((i) => i.token === hashed || i.token === token);
    if (!inv || inv.status !== 'ACCEPTING') return false;
    if (!this.data.brandMemberships) this.data.brandMemberships = [];
    for (const row of rows) {
      const idx = this.data.brandMemberships.findIndex(
        (m) => m.userId === row.userId && m.blogId === row.blogId
      );
      if (idx >= 0) this.data.brandMemberships[idx] = { ...row };
      else this.data.brandMemberships.push({ ...row });
    }
    inv.status = 'ACCEPTED';
    await this.flush();
    return true;
  }

  async listBrandMembershipsForUser(userId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    return (this.data.brandMemberships ?? [])
      .filter((m) => m.userId === userId)
      .map((m) => ({ ...m }));
  }

  async listBrandMembershipsByOwner(ownerUserId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    return (this.data.brandMemberships ?? [])
      .filter((m) => m.ownerUserId === ownerUserId)
      .map((m) => ({ ...m }));
  }

  async getBrandMembership(userId: number, blogId: number): Promise<BrandMembershipRow | null> {
    await this.ensureReady();
    const hit = (this.data.brandMemberships ?? []).find(
      (m) => m.userId === userId && m.blogId === blogId
    );
    return hit ? { ...hit } : null;
  }

  async revokeBrandMembership(userId: number, blogId: number): Promise<void> {
    await this.ensureReady();
    if (!this.data.brandMemberships) return;
    this.data.brandMemberships = this.data.brandMemberships.filter(
      (m) => !(m.userId === userId && m.blogId === blogId)
    );
    await this.flush();
  }

  async revokeBrandMembershipsByOwnerAndUser(ownerUserId: number, userId: number): Promise<void> {
    await this.ensureReady();
    if (!this.data.brandMemberships) return;
    this.data.brandMemberships = this.data.brandMemberships.filter(
      (m) => !(m.ownerUserId === ownerUserId && m.userId === userId)
    );
    await this.flush();
  }

  async reserveMediaBytes(id: string, userId: number, size: number, expires: number): Promise<boolean> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const assets = this.data.mediaAssets;
      const holds = (this.data.mediaHolds ?? []).filter(h => h.expires > Date.now() && !assets.some(a => a.id === h.id));
      const total = assets.reduce((n, a) => n + (a.userId === userId ? a.sizeBytes : 0), 0)
        + holds.reduce((n, h) => n + (h.userId === userId ? h.size : 0), 0);
      if (total + size > 5 * 1024 ** 3) return false;
      this.data.mediaHolds = [...holds, { id, userId, size, expires }];
      await this.flushUnlocked();
      return true;
    });
  }

  async releaseMediaHold(id: string): Promise<void> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      if (!this.data.mediaHolds?.length) return;
      const next = this.data.mediaHolds.filter((h) => h.id !== id);
      if (next.length !== this.data.mediaHolds.length) {
        this.data.mediaHolds = next;
        await this.flushUnlocked();
      }
    });
  }

  async saveMediaAsset(row: MediaAssetRow): Promise<void> {
    await this.ensureReady();
    this.data.mediaAssets = this.data.mediaAssets.filter((m) => m.id !== row.id);
    this.data.mediaAssets.unshift({ ...row });
    await this.flush();
  }

  async getMediaAsset(id: string): Promise<MediaAssetRow | null> {
    await this.ensureReady();
    const hit = this.data.mediaAssets.find((m) => m.id === id);
    return hit ? { ...hit } : null;
  }

  async listMediaAssets(blogId: number) {
    await this.ensureReady();
    return this.data.mediaAssets
      .filter((m) => m.blogId === blogId)
      .slice(0, 100)
      .map(({ dataBase64: _ignored, ...rest }) => rest);
  }

  async savePaymentOrder(row: PaymentOrderRow): Promise<void> {
    await this.ensureReady();
    const idx = this.data.paymentOrders.findIndex((p) => p.orderId === row.orderId);
    if (idx >= 0) this.data.paymentOrders[idx] = { ...row };
    else this.data.paymentOrders.unshift({ ...row });
    await this.flush();
  }

  async getPaymentOrder(orderId: string): Promise<PaymentOrderRow | null> {
    await this.ensureReady();
    const hit = this.data.paymentOrders.find((p) => p.orderId === orderId);
    return hit ? { ...hit } : null;
  }

  async listUserPaymentOrders(userId: number): Promise<PaymentOrderRow[]> {
    await this.ensureReady();
    return this.data.paymentOrders.filter((p) => p.userId === userId).slice(0, 50);
  }

  async claimPaymentOrderFulfillment(
    orderId: string,
    staleSeconds = 60,
    explicitClaimToken?: string
  ): Promise<'claimed' | 'already_paid' | 'already_reversed' | 'in_progress' | 'not_found'> {
    await this.ensureReady();
    const order = this.data.paymentOrders.find((p) => p.orderId === orderId);
    if (!order) return 'not_found';
    if (order.status === 'PAID') return 'already_paid';
    if (order.status === 'REVERSED') return 'already_reversed';

    if (!this.data.billingFulfillmentLocks) this.data.billingFulfillmentLocks = [];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter(
      (l) => !(l.orderId === orderId && l.claimedAt <= staleIso)
    );

    if (this.data.billingFulfillmentLocks.some((l) => l.orderId === orderId)) {
      return 'in_progress';
    }
    this.data.billingFulfillmentLocks.push({
      orderId,
      claimToken: explicitClaimToken?.trim() || randomToken('clm', 10),
      claimedAt: nowIso
    });
    await this.flush();
    return 'claimed';
  }

  async completePaymentOrderFulfillment(
    orderId: string,
    paidAt: string,
    claimToken?: string
  ): Promise<boolean> {
    await this.ensureReady();
    if (claimToken) {
      const lock = (this.data.billingFulfillmentLocks ?? []).find(
        (l) => l.orderId === orderId && l.claimToken === claimToken
      );
      if (!lock) return false;
    }
    const order = this.data.paymentOrders.find((p) => p.orderId === orderId);
    if (!order || order.status === 'REVERSED') {
      if (this.data.billingFulfillmentLocks) {
        this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter((l) =>
          claimToken ? !(l.orderId === orderId && l.claimToken === claimToken) : l.orderId !== orderId
        );
        await this.flush();
      }
      return false;
    }
    order.status = 'PAID';
    order.paidAt = paidAt;
    const redemptions = this.data.couponRedemptions ??= [];
    if (order.couponCode && !redemptions.some((item) => item.orderId === orderId)) {
      redemptions.push({ orderId, couponCode: order.couponCode, userId: order.userId, createdAt: paidAt });
    }
    if (this.data.billingFulfillmentLocks) {
      this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter((l) =>
        claimToken ? !(l.orderId === orderId && l.claimToken === claimToken) : l.orderId !== orderId
      );
    }
    await this.flush();
    return true;
  }

  async failPendingPaymentOrder(orderId: string, status: 'FAILED' | 'EXPIRED'): Promise<string | null> {
    await this.ensureReady();
    const order = this.data.paymentOrders.find((item) => item.orderId === orderId);
    if (order?.status !== 'PENDING' || this.data.billingFulfillmentLocks?.some((item) => item.orderId === orderId)) {
      return null;
    }
    order.status = status;
    this.data.couponRedemptions = (this.data.couponRedemptions ?? []).filter((item) => item.orderId !== orderId);
    await this.flush();
    return order.couponCode;
  }

  async markPaymentOrderReversed(
    orderId: string
  ): Promise<{ couponCode: string | null; previousStatus: PaymentOrderRow['status'] | null }> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const order = this.data.paymentOrders.find((item) => item.orderId === orderId);
      const previousStatus = order?.status ?? null;
      const couponCode = order?.couponCode ?? null;
      if (this.data.billingFulfillmentLocks) {
        this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter(
          (l) => l.orderId !== orderId
        );
      }
      if (order) {
        // Release coupon holds only for unsettled orders (paidAt === null); settled orders retain their redemption across reversal retries.
        if (order.status !== 'PAID' && !order.paidAt) {
          this.data.couponRedemptions = (this.data.couponRedemptions ?? []).filter(
            (item) => item.orderId !== orderId
          );
        }
        order.status = 'REVERSED';
      }
      await this.flushUnlocked();
      return { couponCode, previousStatus };
    });
  }

  async releasePaymentOrderFulfillment(orderId: string, claimToken?: string): Promise<void> {
    await this.ensureReady();
    if (this.data.billingFulfillmentLocks) {
      this.data.billingFulfillmentLocks = this.data.billingFulfillmentLocks.filter((l) =>
        claimToken ? !(l.orderId === orderId && l.claimToken === claimToken) : l.orderId !== orderId
      );
      await this.flush();
    }
  }

  async reserveCouponRedemption(params: {
    code: string;
    orderId: string;
    userId: number;
    maxRedemptions: number;
  }): Promise<{ reserved: boolean; count: number }> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const code = params.code.trim().toUpperCase();
      const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
      const previous = this.data.couponRedemptions ?? [];
      const active = previous.filter(row => row.couponCode !== code || row.createdAt > cutoff ||
        this.data.paymentOrders.some(order => order.orderId === row.orderId && (order.status === 'PAID' || Boolean(order.paidAt))) ||
        this.data.billingFulfillmentLocks?.some(lock => lock.orderId === row.orderId));
      const existing = active.find(row => row.orderId === params.orderId);
      const sameCode = active.filter(row => row.couponCode === code);
      const insert = !existing && sameCode.length < params.maxRedemptions &&
        !sameCode.some(row => row.userId === params.userId);
      if (insert) active.push({
        orderId: params.orderId, couponCode: code, userId: params.userId, createdAt: new Date().toISOString()
      });
      if (insert || active.length !== previous.length) {
        this.data.couponRedemptions = active;
        try {
          await this.flushUnlocked();
        } catch (error) {
          this.data.couponRedemptions = previous;
          throw error;
        }
      }
      return {
        reserved: insert || (existing?.couponCode === code && existing.userId === params.userId),
        count: sameCode.length + Number(insert)
      };
    });
  }

  async releaseCouponRedemption(orderId: string): Promise<void> {
    await this.ensureReady();
    if (this.data.couponRedemptions) {
      this.data.couponRedemptions = this.data.couponRedemptions.filter((r) => r.orderId !== orderId);
      await this.flush();
    }
  }

  async countCouponRedemptions(code: string): Promise<number> {
    await this.ensureReady();
    const normalized = code.trim().toUpperCase();
    return (this.data.couponRedemptions ?? []).filter((r) => r.couponCode === normalized).length;
  }

  async recordInvoice(invoice: InvoiceItem): Promise<void> {
    await this.ensureReady();
    await this.withPersistLock(async () => {
      if (!this.data.invoices) this.data.invoices = [];
      const orderId =
        invoice.orderId ?? (invoice.id.startsWith('INV-') ? invoice.id.slice(4) : null);
      const exists = this.data.invoices.some(
        (i) => i.id === invoice.id || (orderId !== null && i.orderId === orderId)
      );
      if (exists) return;
      this.data.invoices.unshift({
        ...invoice,
        orderId,
        createdAt: invoice.createdAt || new Date().toISOString()
      });
      try {
        await this.flushUnlocked();
      } catch (error) {
        this.data.invoices.shift();
        throw error;
      }
    });
  }

  async markInvoiceRefunded(orderId: string, fallbackInvoice?: InvoiceItem): Promise<void> {
    await this.ensureReady();
    if (!orderId) return;
    await this.withPersistLock(async () => {
      const prevInvoices = (this.data.invoices ?? []).map((inv) => ({ ...inv }));
      const prevMetaInvoices = (this.data.globalMeta.invoices ?? []).map((inv) => ({ ...inv }));
      let found = false;
      let changed = false;
      for (const inv of this.data.invoices ?? []) {
        if (inv.orderId === orderId || inv.id === `INV-${orderId}`) {
          found = true;
          if (inv.status !== 'REFUNDED') {
            inv.status = 'REFUNDED';
            changed = true;
          }
        }
      }
      for (const inv of this.data.globalMeta.invoices ?? []) {
        if (inv.orderId === orderId || inv.id === `INV-${orderId}`) {
          found = true;
          if (inv.status !== 'REFUNDED') {
            inv.status = 'REFUNDED';
            changed = true;
          }
        }
      }
      if (!found && fallbackInvoice) {
        if (!this.data.invoices) this.data.invoices = [];
        this.data.invoices.unshift({
          ...fallbackInvoice,
          id: fallbackInvoice.id || `INV-${orderId}`,
          orderId,
          status: 'REFUNDED',
          createdAt: fallbackInvoice.createdAt || new Date().toISOString()
        });
        changed = true;
      }
      if (changed) {
        try {
          await this.flushUnlocked();
        } catch (err) {
          this.data.invoices = prevInvoices;
          this.data.globalMeta.invoices = prevMetaInvoices;
          throw err;
        }
      }
    });
  }

  async listInvoicesPage(options?: { limit?: number; offset?: number }): Promise<{
    items: InvoiceItem[];
    total: number;
  }> {
    await this.ensureReady();
    const safeLimit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const safeOffset = Math.max(0, options?.offset ?? 0);
    const list: InvoiceItem[] = [...(this.data.invoices ?? [])];
    const seen = new Set(list.map((i) => i.id));
    for (const legacy of this.data.globalMeta.invoices ?? []) {
      if (!legacy?.id || seen.has(legacy.id)) continue;
      seen.add(legacy.id);
      list.push({ ...legacy });
    }
    return {
      total: list.length,
      items: list.slice(safeOffset, safeOffset + safeLimit).map((i) => ({ ...i }))
    };
  }

  async listInvoices(limit = 200): Promise<InvoiceItem[]> {
    const page = await this.listInvoicesPage({ limit, offset: 0 });
    return page.items;
  }

  async backfillDerivedIndexes() {
    await this.ensureReady();
    const now = new Date().toISOString();
    if (!this.data.scheduledPosts) this.data.scheduledPosts = [];
    if (!this.data.autolistSchedules) this.data.autolistSchedules = [];
    if (!this.data.userPlanExpiries) this.data.userPlanExpiries = [];
    if (!this.data.brandMemberships) this.data.brandMemberships = [];
    if (!this.data.invoices) this.data.invoices = [];

    const emailToUserId = new Map<string, number>();
    for (const u of this.data.users) {
      emailToUserId.set(u.email.trim().toLowerCase(), u.userId);
    }

    let scheduledPosts = 0;
    let autolists = 0;
    let memberships = 0;
    let invoices = 0;
    let planExpiries = 0;

    for (const u of this.data.users) {
      const brandTz = new Map<number, string>();
      const activeBrands = new Set<number>();
      for (const b of u.workspace.brands) {
        brandTz.set(b.blogId, b.timezone || 'UTC');
        if (!b.deleted) activeBrands.add(b.blogId);
      }
      for (const post of u.workspace.plannerPosts) {
        if (post.status !== 'SCHEDULED' || !activeBrands.has(post.blogId)) continue;
        if (this.data.scheduledPosts.some((sp) => sp.userId === u.userId && sp.postId === post.id)) continue;
        const normalizedIso =
          zonedLocalToUtcIso(post.scheduledAt, brandTz.get(post.blogId) || 'UTC') ||
          post.scheduledAt;
        this.data.scheduledPosts.push({
          postId: post.id,
          userId: u.userId,
          blogId: post.blogId,
          scheduledAt: normalizedIso,
          status: 'SCHEDULED',
          claimedAt: null,
          claimToken: null,
          updatedAt: now
        });
        scheduledPosts += 1;
      }
      for (const al of u.workspace.autolists) {
        if (!al.active || (al.entries?.length ?? 0) === 0 || !al.nextRunAt || !activeBrands.has(al.blogId)) continue;
        if (this.data.autolistSchedules.some((a) => a.userId === u.userId && a.autolistId === al.id)) continue;
        this.data.autolistSchedules.push({
          autolistId: al.id,
          userId: u.userId,
          blogId: al.blogId,
          nextRunAt: al.nextRunAt
        });
        autolists += 1;
      }
      if (u.role !== 'ADMIN' && u.plan !== 'FREE' && u.status === 'ACTIVE') {
        if (!this.data.userPlanExpiries.some((e) => e.userId === u.userId)) {
          const expiresAt =
            u.workspace.user.trialActive && u.workspace.user.trialEndsAt
              ? u.workspace.user.trialEndsAt
              : u.workspace.user.validUntil || '2099-12-31T23:59:59.000Z';
          this.data.userPlanExpiries.push({ userId: u.userId, expiresAt });
          planExpiries += 1;
        }
      }
      const authoritative = new Set<string>();
      for (const member of u.workspace.teamMembers) {
        if (member.status !== 'ACTIVE' || member.role === 'OWNER') continue;
        const collabUserId =
          typeof member.collaboratorUserId === 'number'
            ? member.collaboratorUserId
            : emailToUserId.get(member.email.trim().toLowerCase());
        if (!collabUserId || collabUserId === u.userId) continue;
        if (member.collaboratorUserId !== collabUserId) {
          member.collaboratorUserId = collabUserId;
        }
        for (const blogId of member.assignedBrands) {
          if (!activeBrands.has(blogId)) continue;
          authoritative.add(`${collabUserId}:${blogId}`);
          if (this.data.brandMemberships.some((m) => m.userId === collabUserId && m.blogId === blogId)) {
            continue;
          }
          this.data.brandMemberships.push({
            userId: collabUserId,
            ownerUserId: u.userId,
            blogId,
            role: member.role,
            createdAt: now
          });
          memberships += 1;
        }
      }
      this.data.brandMemberships = this.data.brandMemberships.filter(
        (m) => m.ownerUserId !== u.userId || authoritative.has(`${m.userId}:${m.blogId}`)
      );
    }

    for (const inv of this.data.globalMeta.invoices ?? []) {
      if (!inv?.id) continue;
      const orderId = inv.orderId ?? (inv.id.startsWith('INV-') ? inv.id.slice(4) : null);
      if (this.data.invoices.some((i) => i.id === inv.id || (orderId && i.orderId === orderId))) {
        continue;
      }
      this.data.invoices.push({ ...inv, orderId });
      invoices += 1;
    }
    this.data.globalMeta.invoices = [];

    if (scheduledPosts + autolists + memberships + invoices + planExpiries > 0) {
      await this.flush();
    }
    return { scheduledPosts, autolists, memberships, invoices, planExpiries, completed: true };
  }

  async scrubHistoricalTelemetry() {
    await this.ensureReady();
    // Pass 1 (read-only): resolve every async token hash BEFORE mutating any URL in the live
    // snapshot so no concurrent local-file flush can persist redacted URLs while tokens stay valid.
    const resolvedHashes = new Map<string, string>();
    const collectPendingTokens = (): Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> => {
      const pending: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];
      for (const ev of this.data.webEvents) {
        pending.push(...extractExposedAuthTokensFromUrl(ev.path));
        pending.push(...extractExposedAuthTokensFromUrl(ev.referrer));
      }
      for (const u of this.data.users) {
        for (const ev of u.workspace.attributionEvents) {
          pending.push(...extractExposedAuthTokensFromUrl(ev.path));
          pending.push(...extractExposedAuthTokensFromUrl(ev.referral));
        }
      }
      return pending;
    };

    const resolveMissingHashes = async (
      items: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }>
    ): Promise<void> => {
      for (const item of items) {
        const key = `${item.kind}:${item.token}`;
        if (resolvedHashes.has(key)) continue;
        const hash = item.kind === 'reset' ? await sha256Hex(item.token) : await hashStoredToken(item.token);
        resolvedHashes.set(key, hash);
      }
    };

    await resolveMissingHashes(collectPendingTokens());

    let scrubbedWebEvents = 0;
    let scrubbedWorkspaces = 0;
    let invalidatedTokens = 0;

    // Pass 2 (atomic under persistLock): redact URLs and invalidate every matched token synchronously
    // with zero awaits between redaction and invalidation before flushing.
    for (let pass = 0; pass < 3; pass += 1) {
      const missingBeforeCommit = await this.withPersistLock(async () => {
        const currentTokens = collectPendingTokens();
        const unhashed = currentTokens.filter((item) => !resolvedHashes.has(`${item.kind}:${item.token}`));
        if (unhashed.length > 0 && pass < 2) {
          return unhashed;
        }
        const exposedTokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];
        let passScrubbedWeb = 0;
        let passScrubbedWs = 0;

        for (const ev of this.data.webEvents) {
          const evTokens = [
            ...extractExposedAuthTokensFromUrl(ev.path),
            ...extractExposedAuthTokensFromUrl(ev.referrer)
          ];
          if (evTokens.some((t) => !resolvedHashes.has(`${t.kind}:${t.token}`))) continue;
          exposedTokens.push(...evTokens);
          const cleanPath = sanitizeTelemetryPath(ev.path);
          const cleanRef = sanitizeTelemetryReferrer(ev.referrer);
          if (cleanPath !== ev.path || cleanRef !== ev.referrer) {
            ev.path = cleanPath;
            ev.referrer = cleanRef;
            passScrubbedWeb += 1;
          }
        }

        for (const u of this.data.users) {
          let changed = false;
          for (const ev of u.workspace.attributionEvents) {
            const evTokens = [
              ...extractExposedAuthTokensFromUrl(ev.path),
              ...extractExposedAuthTokensFromUrl(ev.referral)
            ];
            if (evTokens.some((t) => !resolvedHashes.has(`${t.kind}:${t.token}`))) continue;
            exposedTokens.push(...evTokens);
            const cleanPath = sanitizeTelemetryPath(ev.path);
            const cleanRef = sanitizeTelemetryReferrer(ev.referral);
            if (cleanPath !== ev.path || cleanRef !== ev.referral) {
              ev.path = cleanPath;
              ev.referral = cleanRef;
              changed = true;
            }
          }
          if (changed) passScrubbedWs += 1;
        }

        let passInvalidated = 0;
        const seen = new Set<string>();
        const nowIso = new Date().toISOString();
        for (const item of exposedTokens) {
          const k = `${item.kind}:${item.token}`;
          if (seen.has(k)) continue;
          seen.add(k);
          const hashed = resolvedHashes.get(k);
          if (!hashed) continue;
          if (item.kind === 'verification') {
            const hit = this.data.users.find(
              (u) => u.verificationToken === hashed || u.verificationToken === item.token
            );
            if (hit) {
              hit.verificationToken = null;
              hit.version = (typeof hit.version === 'number' && Number.isFinite(hit.version) ? hit.version : 0) + 1;
              hit.updatedAt = nowIso;
              passInvalidated += 1;
            }
          } else if (item.kind === 'reset') {
            const hit = this.data.passwordResets.find((r) => r.tokenHash === hashed && !r.used);
            if (hit) {
              hit.used = true;
              passInvalidated += 1;
            }
          } else if (item.kind === 'invite') {
            const hit = this.data.invitations.find(
              (i) => (i.token === hashed || i.token === item.token) && i.status === 'PENDING'
            );
            if (hit) {
              hit.status = 'REVOKED';
              passInvalidated += 1;
            }
          }
        }

        scrubbedWebEvents += passScrubbedWeb;
        scrubbedWorkspaces += passScrubbedWs;
        invalidatedTokens += passInvalidated;
        if (passScrubbedWeb + passScrubbedWs + passInvalidated > 0) {
          await this.flushUnlocked();
        }
        return null;
      });
      if (!missingBeforeCommit) break;
      await resolveMissingHashes(missingBeforeCommit);
    }

    return { scrubbedWebEvents, scrubbedWorkspaces, invalidatedTokens };
  }

  async getGlobalMeta(): Promise<PlatformGlobalMeta> {
    await this.ensureReady();
    const copy = JSON.parse(JSON.stringify(this.data.globalMeta)) as PlatformGlobalMeta;
    copy.invoices = [];
    const today = new Date().toISOString().slice(0, 10);
    const counter = this.data.dailyApiCounters?.[today];
    if (typeof counter === 'number') {
      copy.apiCallsDate = today;
      copy.apiCallsToday = counter;
    } else if (copy.apiCallsDate !== today) {
      copy.apiCallsDate = today;
      copy.apiCallsToday = 0;
    }
    return copy;
  }

  async saveGlobalMeta(meta: PlatformGlobalMeta): Promise<void> {
    await this.ensureReady();
    const next = JSON.parse(JSON.stringify(meta)) as PlatformGlobalMeta;
    next.invoices = [];
    this.data.globalMeta = next;
    await this.flush();
  }

  async updateGlobalMeta<T>(
    mutator: (meta: PlatformGlobalMeta) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>
  ): Promise<{ meta: PlatformGlobalMeta; value: T }> {
    await this.ensureReady();
    return this.withPersistLock(async () => {
      const prevMeta = this.data.globalMeta;
      const copy = JSON.parse(JSON.stringify(prevMeta)) as PlatformGlobalMeta;
      copy.invoices = [];
      const outcome = await mutator(copy);
      if (!outcome.save) {
        return { meta: copy, value: outcome.value };
      }
      copy.invoices = [];
      this.data.globalMeta = copy;
      try {
        await this.flushUnlocked();
      } catch (err) {
        this.data.globalMeta = prevMeta;
        throw err;
      }
      return { meta: copy, value: outcome.value };
    });
  }

  async incrementApiCallCounter(): Promise<number> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    if (!this.data.dailyApiCounters) this.data.dailyApiCounters = {};
    const next = (this.data.dailyApiCounters[today] ?? 0) + 1;
    this.data.dailyApiCounters[today] = next;
    await this.flush();
    return next;
  }

  async checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowSeconds: number
  ): Promise<RateLimitResult> {
    const nowMs = Date.now();
    const existing = this.rateLimits.get(bucketKey);
    if (!existing || existing.resetAtMs <= nowMs) {
      const next = { count: 1, resetAtMs: nowMs + windowSeconds * 1000 };
      this.rateLimits.set(bucketKey, next);
      return {
        allowed: 1 <= maxHits,
        remaining: Math.max(0, maxHits - 1),
        resetAtMs: next.resetAtMs,
        count: 1
      };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= maxHits,
      remaining: Math.max(0, maxHits - existing.count),
      resetAtMs: existing.resetAtMs,
      count: existing.count
    };
  }

  // Same storage as D1: a counter per brand, UTC day and reason whose reset time is its expiry.
  async recordCollectDrops(blogId: number, day: string, reason: 'ip' | 'key', count: number): Promise<void> {
    if (!(count > 0)) return;
    const key = collectDropKey(blogId, day, reason);
    const existing = this.rateLimits.get(key);
    if (existing) {
      existing.count += Math.floor(count);
      return;
    }
    this.rateLimits.set(key, {
      count: Math.floor(count),
      resetAtMs: Date.parse(`${day}T00:00:00.000Z`) + COLLECT_DROP_RETENTION_DAYS * 86400000
    });
  }

  async listCollectDrops(blogId: number, dayFrom: string, dayTo: string): Promise<CollectDropDay[]> {
    const from = `${collectDropPrefix(blogId)}${dayFrom}`;
    const to = `${collectDropPrefix(blogId)}${dayTo}:~`;
    const rows: Array<{ key: string; count: number }> = [];
    for (const [key, value] of this.rateLimits.entries()) {
      if (key >= from && key <= to) rows.push({ key, count: value.count });
    }
    return foldCollectDrops(rows.sort((a, b) => a.key.localeCompare(b.key)));
  }

  private retentionPruneState: { lastPruneAt: string | null; deferredTicks: number } = {
    lastPruneAt: null,
    deferredTicks: 0
  };

  async getRetentionPruneState(): Promise<{ lastPruneAt: string | null; deferredTicks: number }> {
    return { ...this.retentionPruneState };
  }

  async recordRetentionPruneDeferred(): Promise<void> {
    this.retentionPruneState.deferredTicks += 1;
  }

  async pruneExpiredRecords(webEventRetentionDays = 90): Promise<PruneSummary> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    await this.removeFlowState(
      (s) => s.expiresAt <= nowIso,
      (r) => r.state !== 'PENDING' && r.expiresAt !== null && r.expiresAt <= nowIso
    );

    this.retentionPruneState = { lastPruneAt: nowIso, deferredTicks: 0 };
    const oauthCutoffIso = new Date(nowMs - 3600 * 1000).toISOString();
    const oldestRaw = this.data.webEvents.reduce<string | null>(
      (min, ev) => (min === null || ev.createdAt < min ? ev.createdAt : min),
      null
    );
    const retention = resolveRetentionWindow(nowMs, webEventRetentionDays, oldestRaw);

    const sBefore = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > nowIso);

    const prBefore = this.data.passwordResets.length;
    this.data.passwordResets = this.data.passwordResets.filter(
      (r) => !r.used && r.expiresAt > nowIso
    );

    const oaBefore = this.data.oauthStates.length;
    this.data.oauthStates = this.data.oauthStates.filter((o) => o.createdAt > oauthCutoffIso);

    // Same rule as D1: whole buckets, a bounded batch, facts materialised before removal.
    const deletedWebEvents = this.materialiseWebEventsBefore(retention.windowEndIso);
    if (this.data.webHistoryRetainedFromIso == null) {
      this.data.webHistoryRetainedFromIso = retention.retainedFromIso;
    }

    let deletedRateLimits = 0;
    for (const [k, v] of this.rateLimits.entries()) {
      if (v.resetAtMs <= nowMs) {
        this.rateLimits.delete(k);
        deletedRateLimits += 1;
      }
    }

    const summary: PruneSummary = {
      deletedSessions: sBefore - this.data.sessions.length,
      deletedPasswordResets: prBefore - this.data.passwordResets.length,
      deletedOAuthStates: oaBefore - this.data.oauthStates.length,
      deletedWebEvents,
      deletedRateLimits,
      webEventsFinalizedBefore: retention.windowEndIso,
      webRetentionBacklog: retention.windowEndIso < retention.cutoffIso
    };

    if (
      summary.deletedSessions +
        summary.deletedPasswordResets +
        summary.deletedOAuthStates +
        summary.deletedWebEvents >
      0
    ) {
      await this.flush();
    }
    return summary;
  }
}

function holdReservation(row: FlowDedupeRecordRow, now: string): FlowDedupeRecordRow {
  if (row.state === 'SENT') return row;
  return {
    ...row,
    state: 'AMBIGUOUS',
    expiresAt: row.cooldownMinutes > 0
      ? new Date(Date.parse(now) + row.cooldownMinutes * 60_000).toISOString()
      : null
  };
}
