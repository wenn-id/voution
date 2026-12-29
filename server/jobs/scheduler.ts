import { recordPublishedDeliveries } from '../services/postInventory.js';
import { WEB_EVENT_RETENTION_DAYS } from '../services/webEventFacts.js';
import { randomToken } from '../security/crypto.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { checkMonthlyPostQuota } from '../services/plannerQuota.js';
import {
  computePlannerPostRevision,
  postToRevisionInput,
  resolvePostDestinationAccountIds
} from '../services/plannerRevision.js';
import {
  autoListEntryNeedsHumanApproval,
  LEGACY_COVER_RECEIPT_HOLD_NOTE,
  scheduledDispatchNeedsHumanApproval,
  TOKEN_SCHEDULE_HOLD_NOTE
} from '../services/publishApproval.js';
import {
  mergeDeliveryResults,
  processPendingFlowDeliveries,
  PublishClaimLostError,
  publishPostToConnectedNetworks,
  resolveLegacyCoverPublishHold
} from '../services/socialPublish.js';
import { mergeSyncedBrandState, syncBrandChannelMetrics } from '../services/socialSync.js';
import {
  dispatchExternalAlerts,
  evaluateBrandAlerts,
  recordAlertsInWorkspace,
  resolveBrandAlertConfig,
  type GeneratedAlert
} from '../services/proactiveAlerts.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import {
  SavePreconditionError,
  type AppNotification,
  type EdgeEnv,
  type MaintenanceStepSummary,
  type PlatformRepository,
  type PruneSummary
} from '../types.js';

export interface SchedulerRunSummary {
  checkedUsers: number;
  publishedCount: number;
  failedCount: number;
  enqueuedAutoListPosts: number;
  expiredTrialsCount: number;
  deliveredFlowReplies?: number;
  failedFlowReplies?: number;
  syncedChannelsCount?: number;
  maintenance?: MaintenanceStepSummary;
  prunedRecords?: PruneSummary;
  executedAt: string;
  hasDuePostBacklog?: boolean;
}

export interface SchedulerRunOptions {
  onlyUserId?: number;
  pruneExpired?: boolean;
  /** Override background channel sync (defaults to enabled on global cron when env is bound). */
  autoSyncStaleChannels?: boolean;
  runtime?: 'vps';
}

const WORKSPACE_NOTIFICATION_LIMIT = 50;

/**
 * Caps the notification list while preserving title diversity under flood. When a single
 * scheduler pass produces more notifications than the limit (e.g. dozens of overdue posts
 * failing at once), older duplicates of an already-kept (blogId, title) pair are dropped
 * first, so one-off alerts such as an AutoList quota skip are never evicted by per-post noise.
 */
function capWorkspaceNotifications(notifications: AppNotification[]): AppNotification[] {
  if (notifications.length <= WORKSPACE_NOTIFICATION_LIMIT) return notifications;
  const seen = new Set<string>();
  const kept: AppNotification[] = [];
  for (const n of notifications) {
    const key = `${n.blogId ?? ''} ${n.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(n);
    if (kept.length === WORKSPACE_NOTIFICATION_LIMIT) break;
  }
  return kept;
}

const DEFAULT_INVOCATION_STMT_BUDGET = 44;
const AUTO_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // Refresh each connected channel every 6h (captures 24h Stories + daily followers)
const RETENTION_PRUNE_MAX_INTERVAL_MS = 60 * 60 * 1000; // 1 hour max deadline between cleanups
const RETENTION_PRUNE_MAX_DEFERRED_TICKS = 1; // At most 1 consecutive busy tick may defer retention cleanup

export async function runScheduledJobs(
  repo: PlatformRepository,
  env?: EdgeEnv,
  options: SchedulerRunOptions = {}
): Promise<SchedulerRunSummary> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isGlobalCron = typeof options.onlyUserId !== 'number';
  const isVpsCron = isGlobalCron && options.runtime === 'vps';
  const stmtBudget = isVpsCron ? 600 : isGlobalCron ? DEFAULT_INVOCATION_STMT_BUDGET : 80;
  let estStmts = 0;

  let publishedCount = 0;
  let failedCount = 0;
  let enqueuedAutoListPosts = 0;
  let expiredTrialsCount = 0;
  let prunedRecords: PruneSummary | undefined;
  const touchedUserIds = new Set<number>();

  // -1. Enforce guaranteed retention cleanup deadline even under continuous scheduler traffic
  let pruneOverdue = false;
  if (options.pruneExpired) {
    const pruneState = await repo.getRetentionPruneState();
    estStmts += 1;
    const lastMs = pruneState.lastPruneAt ? Date.parse(pruneState.lastPruneAt) : Number.NaN;
    pruneOverdue =
      !pruneState.lastPruneAt ||
      !Number.isFinite(lastMs) ||
      nowMs - lastMs >= RETENTION_PRUNE_MAX_INTERVAL_MS ||
      pruneState.deferredTicks >= RETENTION_PRUNE_MAX_DEFERRED_TICKS;
    if (pruneOverdue && estStmts + 15 <= stmtBudget) {
      prunedRecords = await repo.pruneExpiredRecords(WEB_EVENT_RETENTION_DAYS);
      estStmts += 15;
    }
  }

  // 0. Advance bounded migration / index backfill / historical telemetry scrub cursors on each cron tick
  let maintenance: MaintenanceStepSummary | undefined;
  if (isGlobalCron && estStmts + 14 <= stmtBudget) {
    const maxWsMut = prunedRecords ? 2 : 4;
    maintenance = await repo.runMaintenanceStep({
      userBatchSize: 20,
      eventBatchSize: 100,
      maxPages: 1,
      maxWorkspaceMutations: maxWsMut,
      drainLimit: 10
    });
    if (
      maintenance.completed &&
      maintenance.scheduledPostsIndexed === 0 &&
      maintenance.autolistsIndexed === 0 &&
      maintenance.scrubbedWebEvents === 0 &&
      maintenance.scrubbedWorkspaces === 0
    ) {
      estStmts += 2;
    } else {
      estStmts +=
        7 +
        (maintenance.scheduledPostsIndexed > 0 ? 4 : 0) +
        (maintenance.scrubbedWebEvents > 0 ? 5 : 0) +
        maintenance.scrubbedWorkspaces * 3;
    }
    estStmts += Math.max(0, (maintenance.invalidationStatements ?? 0) - 1);
  }

  // 1. Query ONLY users whose trial or paid subscription term has expired (indexed lookup, no full-table scan)
  if (estStmts + 12 <= stmtBudget) {
    const expiredIds = await repo.listExpiredPlanUserIds(nowIso, options.onlyUserId);
    estStmts += 1;
    for (const userId of expiredIds) {
      if (isGlobalCron && estStmts + 12 > stmtBudget) break;
      touchedUserIds.add(userId);
      const updated = await runAtomicUserMutation(
        repo,
        userId,
        (fresh) => {
          if (fresh.status !== 'ACTIVE') return { save: false, value: false };
          const changed = evaluateUserTrialStatus(fresh, nowMs);
          return { save: changed, value: changed };
        },
        { hydration: { chunks: 'none' } }
      );
      estStmts += updated?.value ? 12 : 2;
      if (updated?.value) {
        expiredTrialsCount += 1;
      }
    }
  }

  // 1.5. Evaluate due active evergreen AutoLists and enqueue their next post into plannerPosts
  if (estStmts + 14 <= stmtBudget) {
    const autoListLimit = isGlobalCron
      ? Math.max(1, Math.min(20, Math.floor((stmtBudget - estStmts - 2) / 14)))
      : 50;
    const dueAutoLists = await repo.listDueAutoLists(nowIso, {
      onlyUserId: options.onlyUserId,
      limit: autoListLimit
    });
    estStmts += 1;
    for (const dueAl of dueAutoLists) {
      if (isGlobalCron && estStmts + 14 > stmtBudget) break;
      touchedUserIds.add(dueAl.userId);
      const enqueued = await runAtomicUserMutation(
        repo,
        dueAl.userId,
        (fresh) => {
          if (fresh.status !== 'ACTIVE') return { save: false, value: false };
          const al = fresh.workspace.autolists.find((item) => item.id === dueAl.autolistId);
          if (!al || !al.active || !al.nextRunAt) return { save: false, value: false };
          const entries = al.entries ?? [];
          if (entries.length === 0) return { save: false, value: false };
          const nextMs = Date.parse(al.nextRunAt);
          if (!Number.isFinite(nextMs) || nextMs > nowMs) return { save: false, value: false };

          const brand = fresh.workspace.brands.find((b) => b.blogId === al.blogId && !b.deleted);
          if (!brand) return { save: false, value: false };

          // Entries written by an API token / AI agent (or lists last reconfigured by one) are enqueued
          // as held DRAFTs so a human has to schedule them; they never go straight to the publish queue.
          const heldForApproval = autoListEntryNeedsHumanApproval(
            al,
            entries[Math.max(0, Number(al.cursor) || 0) % entries.length]
          );
          const quotaCheck = checkMonthlyPostQuota({
            owner: fresh,
            blogId: al.blogId,
            scheduledAt: nowIso,
            targetStatus: heldForApproval ? 'DRAFT' : 'SCHEDULED'
          });
          if (!quotaCheck.allowed) {
            al.nextRunAt = computeNextAutoListRunIso(al.scheduleRule, brand.timezone || 'UTC', nowMs, nextMs);
            fresh.workspace.notifications.unshift({
              id: `ntf-al-quota-${al.id}-${nowMs}`,
              blogId: al.blogId,
              title: 'AutoList skipped: monthly quota reached',
              body: `AutoList "${al.name}" skipped enqueue because ${quotaCheck.error}`,
              category: 'unread',
              createdAt: nowIso,
              read: false
            });
            fresh.workspace.notifications = capWorkspaceNotifications(fresh.workspace.notifications);
            return { save: true, value: false };
          }

          const cursor = Math.max(0, Number(al.cursor) || 0) % entries.length;
          const entry = entries[cursor];
          al.cursor = (cursor + 1) % entries.length;
          al.postsCount = entries.length;
          al.lastRunAt = nowIso;
          al.nextRunAt = computeNextAutoListRunIso(al.scheduleRule, brand.timezone || 'UTC', nowMs, nextMs);

          fresh.workspace.plannerPosts.push({
            id: randomToken('alpost', 16),
            blogId: al.blogId,
            scheduledAt: nowIso,
            text: entry.text,
            firstComment: entry.firstComment || '',
            media: entry.media ? [...entry.media] : [],
            networks: al.networks.length ? [...al.networks] : ['instagram'],
            status: heldForApproval ? 'DRAFT' : 'SCHEDULED',
            notes: heldForApproval
              ? `Enqueued by AutoList "${al.name}". ${TOKEN_SCHEDULE_HOLD_NOTE}`
              : `Enqueued by AutoList "${al.name}"`,
            ...(heldForApproval ? { createdVia: 'api_token' as const, lastEditedVia: 'api_token' as const } : {})
          });
          return { save: true, value: true };
        },
        { hydration: { chunks: ['plannerPosts'] } }
      );
      estStmts += enqueued?.value ? 14 : 3;
      if (enqueued?.value) {
        enqueuedAutoListPosts += 1;
      }
    }
  }

  // Keep global batches bounded. The VPS can request a follow-up tick when work remains.
  const PER_POST_STMT_COST = 18;
  const flowReserve = 4;
  const maxDuePostsThisTick = isGlobalCron
    ? Math.max(0, Math.min(20, Math.floor((stmtBudget - estStmts - flowReserve - 1) / PER_POST_STMT_COST)))
    : 50;
  const duePosts =
    maxDuePostsThisTick > 0
      ? await repo.listDueScheduledPosts(nowIso, {
          onlyUserId: options.onlyUserId,
          staleSeconds: 120,
          limit: maxDuePostsThisTick
        })
      : [];
  if (maxDuePostsThisTick > 0) estStmts += 1;

  let stoppedWithDuePosts = false;
  for (const due of duePosts) {
    if (isGlobalCron && estStmts + PER_POST_STMT_COST + flowReserve > stmtBudget) {
      stoppedWithDuePosts = true;
      break;
    }
    const claimToken = await repo.claimScheduledPost(due.postId, 120, due.userId);
    estStmts += 2;
    if (!claimToken) continue;

    touchedUserIds.add(due.userId);
    const user = await repo.getUserById(due.userId, { chunks: ['plannerPosts', 'deletedPosts'] });
    estStmts += 2;
    if (!user || user.status !== 'ACTIVE') {
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      estStmts += 1;
      continue;
    }

    const post = user.workspace.plannerPosts.find((p) => p.id === due.postId);
    if (!post || post.status !== 'SCHEDULED') {
      await repo.finalizeScheduledPost(
        due.postId,
        claimToken,
        post?.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED'
      );
      estStmts += 1;
      continue;
    }

    const brand = user.workspace.brands.find((b) => b.blogId === post.blogId && !b.deleted);
    if (!brand) {
      // Brand was deleted: never dispatch to external providers; move queued post to held DRAFT
      await runAtomicUserMutation(
        repo,
        due.userId,
        (fresh) => {
          const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
          if (!targetPost || targetPost.status !== 'SCHEDULED') return { save: false, value: false };
          targetPost.status = 'DRAFT';
          targetPost.heldByBrandDelete = true;
          targetPost.notes = 'Held: brand was deleted before scheduled dispatch.';
          return { save: true, value: true };
        },
        { hydration: { chunks: ['plannerPosts'] } }
      );
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      estStmts += 14;
      continue;
    }

    const normalizedIso = zonedLocalToUtcIso(post.scheduledAt, brand.timezone || 'UTC');
    const dueMs = normalizedIso ? Date.parse(normalizedIso) : Number.NaN;
    if (!normalizedIso || !Number.isFinite(dueMs)) {
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      estStmts += 1;
      continue;
    }
    if (dueMs > nowMs) {
      await repo.finalizeScheduledPost(due.postId, claimToken, 'SCHEDULED', normalizedIso);
      estStmts += 1;
      continue;
    }

    // LOW-38: Do not blast severely overdue posts all at once after prolonged downtime unless
    // the post already has an in-flight provider job/retry receipt.
    const rawMaxLateHours = env?.MAX_SCHEDULE_LATENESS_HOURS?.trim();
    let effectiveMaxLateHours = 24;
    if (rawMaxLateHours !== undefined && rawMaxLateHours !== '') {
      const parsed = Number(rawMaxLateHours);
      if (parsed === 0) {
        effectiveMaxLateHours = 0;
      } else if (Number.isFinite(parsed) && parsed > 0) {
        effectiveMaxLateHours = parsed;
      } else {
        console.warn(
          `[scheduler] ignoring invalid MAX_SCHEDULE_LATENESS_HOURS="${rawMaxLateHours}"; keeping default 24h limit.`
        );
      }
    }
    const maxLatenessMs = effectiveMaxLateHours > 0 ? effectiveMaxLateHours * 3600 * 1000 : 0;
    const hasActiveDeliveryState = (post.deliveryResults ?? []).some(
      (d) =>
        d.status === 'PROCESSING' ||
        d.status === 'RETRY' ||
        d.status === 'PUBLISHED' ||
        d.status === 'UNCONFIRMED'
    );
    const hasArchivedConfirmedReceiptForPost = async (
      workspace: typeof user.workspace,
      targetBrand: typeof brand,
      target: typeof post
    ): Promise<boolean> => {
      if (!target.networks.length) return false;
      const targetRev = await computePlannerPostRevision(postToRevisionInput(target));
      const targetAccounts = resolvePostDestinationAccountIds(targetBrand, target.networks);
      const revPrefix = `${target.id}-rev-`;
      const archived = [
        ...workspace.plannerPosts.filter((p) => p.id.startsWith(revPrefix)),
        ...workspace.deletedPosts.filter((p) => p.id === target.id || p.id.startsWith(revPrefix))
      ];
      const coveredNetworks = new Set<string>();
      for (const candidate of archived) {
        const candidateRev = await computePlannerPostRevision(postToRevisionInput(candidate));
        if (candidateRev !== targetRev) continue;
        for (const d of candidate.deliveryResults ?? []) {
          const expectedAcc = targetAccounts?.[d.network];
          const receiptMatchesAccount = (r: { status: string; accountId?: string }) =>
            r.status === 'PUBLISHED' &&
            (expectedAcc
              ? typeof r.accountId === 'string' && r.accountId === expectedAcc
              : !r.accountId);
          if (
            receiptMatchesAccount(d) ||
            (d.supersededAccountReceipts ?? []).some((s) => receiptMatchesAccount(s))
          ) {
            coveredNetworks.add(d.network);
          }
        }
      }
      // Exempt from lateness cutoff ONLY if every destination is already confirmed for its current connected account.
      return target.networks.every((net) => coveredNetworks.has(net));
    };
    const hasArchivedConfirmed =
      maxLatenessMs > 0 && nowMs - dueMs > maxLatenessMs && !hasActiveDeliveryState
        ? await hasArchivedConfirmedReceiptForPost(user.workspace, brand, post)
        : false;
    if (maxLatenessMs > 0 && nowMs - dueMs > maxLatenessMs && !hasActiveDeliveryState && !hasArchivedConfirmed) {
      let missedOutcome: Awaited<ReturnType<typeof runAtomicUserMutation<{ save: boolean; value: { markedFailed: boolean } }>>> = null;
      let claimLostDuringMissed = false;
      try {
        missedOutcome = await runAtomicUserMutation(
          repo,
          due.userId,
          async (fresh) => {
            const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
            if (!targetPost || targetPost.status !== 'SCHEDULED') {
              return { save: false, value: { markedFailed: false } };
            }
            const liveBrand = fresh.workspace.brands.find((b) => b.blogId === targetPost.blogId && !b.deleted);
            if (!liveBrand) {
              return { save: false, value: { markedFailed: false } };
            }
            const liveDueIso = zonedLocalToUtcIso(targetPost.scheduledAt, liveBrand.timezone || 'UTC');
            const liveDueMs = liveDueIso ? Date.parse(liveDueIso) : Number.NaN;
            const liveActiveDelivery = (targetPost.deliveryResults ?? []).some(
              (d) =>
                d.status === 'PROCESSING' ||
                d.status === 'RETRY' ||
                d.status === 'PUBLISHED' ||
                d.status === 'UNCONFIRMED'
            );
            if (
              !Number.isFinite(liveDueMs) ||
              nowMs - liveDueMs <= maxLatenessMs ||
              liveActiveDelivery ||
              (await hasArchivedConfirmedReceiptForPost(fresh.workspace, liveBrand, targetPost))
            ) {
              return { save: false, value: { markedFailed: false } };
            }
            targetPost.status = 'FAILED';
            targetPost.notes = `Missed scheduled window (more than ${effectiveMaxLateHours}h overdue); move to Trash and restore to Draft, or create a new post in Planner.`;
            fresh.workspace.notifications.unshift({
              id: `ntf-missed-${targetPost.id}-${nowMs}`,
              blogId: targetPost.blogId,
              title: 'Scheduled post missed its window',
              body: `"${targetPost.text.slice(0, 64)}" was more than ${effectiveMaxLateHours}h overdue and was not published automatically. Move it to Trash and restore to Draft, or create a new post in Planner.`,
              category: 'unread',
              createdAt: nowIso,
              read: false
            });
            fresh.workspace.notifications = capWorkspaceNotifications(fresh.workspace.notifications);
            return { save: true, value: { markedFailed: true } };
          },
          {
            hydration: { chunks: ['plannerPosts', 'deletedPosts'] },
            saveOptions: { requireScheduledPostClaim: { postId: due.postId, claimToken } }
          }
        );
      } catch (err) {
        if (err instanceof SavePreconditionError && err.code === 'SCHEDULE_CLAIM_LOST') {
          claimLostDuringMissed = true;
        } else {
          throw err;
        }
      }
      estStmts += 13;
      if (claimLostDuringMissed) {
        continue;
      }
      let latest = missedOutcome?.user ?? null;
      let claimReleased = !latest;
      for (let attempt = 0; latest && attempt < 3; attempt += 1) {
        const livePost = latest.workspace.plannerPosts.find((p) => p.id === due.postId);
        const liveBrand = latest.workspace.brands.find((b) => b.blogId === livePost?.blogId && !b.deleted);
        const nextAt =
          livePost?.status === 'SCHEDULED' && liveBrand
            ? zonedLocalToUtcIso(livePost.scheduledAt, liveBrand.timezone || 'UTC')
            : null;
        const releaseStatus = nextAt ? 'SCHEDULED' : livePost?.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED';
        const finalized = await repo.finalizeScheduledPost(
          due.postId,
          claimToken,
          releaseStatus,
          nextAt ?? undefined,
          latest.version ?? 0
        );
        estStmts += 1;
        if (finalized !== false) {
          claimReleased = true;
          break;
        }
        if (attempt === 2 || (isGlobalCron && estStmts + 4 + flowReserve > stmtBudget)) break;
        latest = await repo.getUserById(due.userId, { chunks: ['plannerPosts'] });
        estStmts += 2;
      }
      if (!claimReleased && missedOutcome?.user) {
        await repo.releaseScheduledPostClaimFromCommittedPost(due.postId, claimToken);
        estStmts += 1;
      }
      if (missedOutcome?.value?.markedFailed) {
        failedCount += 1;
      }
      continue;
    }

    // Snapshot the exact post content/media/destinations/schedule being dispatched so a concurrent
    // editor modification while provider calls are in flight is NEVER overwritten as PUBLISHED.
    const dispatchedSnapshot = {
      ...post,
      networks: [...post.networks],
      media: post.media.map((m) => ({ ...m })),
      deliveryResults: post.deliveryResults ? post.deliveryResults.map((d) => ({ ...d })) : undefined
    };
    const dispatchedRevision = await computePlannerPostRevision(postToRevisionInput(dispatchedSnapshot, brand));
    const dispatchedPostOnlyRevision = await computePlannerPostRevision(postToRevisionInput(dispatchedSnapshot));
    const expectedDestinationAccountIds = resolvePostDestinationAccountIds(brand, dispatchedSnapshot.networks);

    if (scheduledDispatchNeedsHumanApproval(post, dispatchedRevision)) {
      // Last written by an API token / AI agent with no human approval for this exact revision:
      // never dispatch to external providers; move the queued post back to a held DRAFT.
      await runAtomicUserMutation(
        repo,
        due.userId,
        (fresh) => {
          const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
          if (!targetPost || targetPost.status !== 'SCHEDULED') return { save: false, value: false };
          targetPost.status = 'DRAFT';
          targetPost.notes = TOKEN_SCHEDULE_HOLD_NOTE;
          fresh.workspace.notifications.unshift({
            id: `ntf-hold-${targetPost.id}-${nowMs}`,
            blogId: targetPost.blogId,
            title: 'Scheduled post held for approval',
            body: 'A post scheduled via API token / AI agent was not published because no signed-in human approved it. It was returned to DRAFT.',
            category: 'unread',
            createdAt: nowIso,
            read: false
          });
          fresh.workspace.notifications = capWorkspaceNotifications(fresh.workspace.notifications);
          return { save: true, value: true };
        },
        { hydration: { chunks: ['plannerPosts'] } }
      );
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED');
      estStmts += 14;
      continue;
    }

    const legacyCoverHold = await resolveLegacyCoverPublishHold({
      plannerPosts: [...user.workspace.plannerPosts, ...user.workspace.deletedPosts],
      post: dispatchedSnapshot,
      expectedDestinationAccountIds
    });
    if (legacyCoverHold) {
      const holdOutcome = await runAtomicUserMutation(
        repo,
        due.userId,
        async (fresh) => {
          const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
          if (!targetPost || targetPost.status !== 'SCHEDULED') return { save: false, value: null };
          const liveBrand = fresh.workspace.brands.find((b) => b.blogId === targetPost.blogId && !b.deleted);
          const liveHold = await resolveLegacyCoverPublishHold({
            plannerPosts: [...fresh.workspace.plannerPosts, ...fresh.workspace.deletedPosts],
            post: targetPost,
            expectedDestinationAccountIds: resolvePostDestinationAccountIds(liveBrand, targetPost.networks)
          });
          if (!liveHold) return { save: false, value: null };

          const heldNetworks = liveHold.networks.join(', ');
          targetPost.status = 'DRAFT';
          targetPost.notes = `${LEGACY_COVER_RECEIPT_HOLD_NOTE} (${heldNetworks})`;
          fresh.workspace.notifications.unshift({
            id: `ntf-cover-hold-${targetPost.id}-${nowMs}`,
            blogId: targetPost.blogId,
            title: 'Scheduled post held for review',
            body: `A scheduled post with a custom cover was not published automatically because an earlier delivery (${heldNetworks}) predates cover-image tracking and could not be verified. It was returned to DRAFT; check the destination before publishing again.`,
            category: 'unread',
            createdAt: nowIso,
            read: false
          });
          fresh.workspace.notifications = capWorkspaceNotifications(fresh.workspace.notifications);
          return { save: true, value: null };
        },
        { hydration: { chunks: ['plannerPosts', 'deletedPosts'] } }
      );
      estStmts += 13;
      // Workspace saves preserve active claims. Compare the committed version at the point the
      // claim is released so an edit in that window cannot leave the previous schedule queued.
      let latest = holdOutcome?.user ?? null;
      let claimReleased = !latest;
      for (let attempt = 0; latest && attempt < 3; attempt += 1) {
        const livePost = latest.workspace.plannerPosts.find((p) => p.id === due.postId);
        const liveBrand = latest.workspace.brands.find((b) => b.blogId === livePost?.blogId && !b.deleted);
        const nextAt = livePost?.status === 'SCHEDULED' && liveBrand
          ? zonedLocalToUtcIso(livePost.scheduledAt, liveBrand.timezone || 'UTC')
          : null;
        const finalStatus = nextAt ? 'SCHEDULED' : livePost?.status === 'PUBLISHED' ? 'PUBLISHED' : 'FAILED';
        const finalized = await repo.finalizeScheduledPost(
          due.postId, claimToken, finalStatus, nextAt ?? undefined, latest.version ?? 0
        );
        estStmts += 1;
        if (finalized !== false) {
          claimReleased = true;
          break;
        }
        if (attempt === 2 || (isGlobalCron && estStmts + 4 + flowReserve > stmtBudget)) break;
        latest = await repo.getUserById(due.userId, { chunks: ['plannerPosts'] });
        estStmts += 2;
      }
      if (!claimReleased && holdOutcome?.user) {
        // Every versioned release lost to a newer workspace save (or the statement budget ran
        // out). Nothing was dispatched, so give the claim back now instead of leaving the row in
        // PUBLISHING until the claim expires. The outcome is taken from the post as committed at
        // that moment, in the same atomic step as the release: a post that is live again
        // (SCHEDULED) is released for the next tick, which re-reads it; a post still held as
        // DRAFT (or removed) retires the row, so it never comes back into the due queue and
        // takes a slot from a post that is actually due.
        await repo.releaseScheduledPostClaimFromCommittedPost(due.postId, claimToken);
        estStmts += 1;
      }
      continue;
    }

    const isApprovalGatedDispatch = post.lastEditedVia === 'api_token';
    const savedProgressReceiptKeys = new Set<string>();
    const receiptKey = (d: {
      network: string;
      status: string;
      providerPostId?: string;
      providerJobId?: string;
    }) => `${d.network}:${d.status}:${d.providerPostId || d.providerJobId || ''}`;
    let res: Awaited<ReturnType<typeof publishPostToConnectedNetworks>>;
    try {
      res = await publishPostToConnectedNetworks({
        repo,
        env,
        workspace: user.workspace,
        post: dispatchedSnapshot,
        claimToken,
        deferPostInventory: true,
        expectedDestinationAccountIds,
        requirePinnedDestinationAccounts: isApprovalGatedDispatch,
        onDestinationResult: async (partialResults) => {
          const progSaved = await runAtomicUserMutation(
            repo,
            due.userId,
            async (fresh) => {
              const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
              if (targetPost) {
                // Separate post content/schedule edits from connection changes so an account
                // disconnect/reconnect mid-flight never discards accepted delivery receipts.
                const livePostOnlyRev = await computePlannerPostRevision(postToRevisionInput(targetPost));
                if (livePostOnlyRev !== dispatchedPostOnlyRevision) {
                  // Do not attach dispatched revision receipts onto a newer concurrent draft
                  return { save: false, value: false };
                }
                targetPost.deliveryResults = mergeDeliveryResults(targetPost.deliveryResults, partialResults);
                return { save: true, value: true };
              }
              // Post was trashed mid-flight: persist accepted receipts onto the archived record too!
              const trashedPost = fresh.workspace.deletedPosts.find((p) => p.id === due.postId);
              if (trashedPost) {
                trashedPost.deliveryResults = mergeDeliveryResults(trashedPost.deliveryResults, partialResults);
                return { save: true, value: true };
              }
              return { save: false, value: false };
            },
            { hydration: { chunks: ['plannerPosts', 'deletedPosts'] } }
          );
          if (progSaved?.value) {
            for (const item of partialResults) {
              savedProgressReceiptKeys.add(receiptKey(item));
            }
          }
          estStmts += 12;
        }
      });
    } catch (err) {
      if (err instanceof PublishClaimLostError) {
        console.warn('[scheduler] publish claim lost while dispatching post; skipping finalization:', due.postId);
        continue;
      }
      console.error('[scheduler] unexpected error while dispatching scheduled post:', due.postId, err);
      await repo.finalizeScheduledPost(due.postId, claimToken, 'FAILED').catch(() => undefined);
      estStmts += 1;
      failedCount += 1;
      continue;
    }
    estStmts += dispatchedSnapshot.networks.length;

    const retryAt = res.deliveryResults.filter(r => r.status === 'RETRY' || r.status === 'PROCESSING')
      .map(r => r.retryAt || '').filter(Boolean).sort()[0];
    const finalStatus: 'PUBLISHED' | 'FAILED' = res.allSucceeded ? 'PUBLISHED' : 'FAILED';
    const notification = res.allSucceeded
      ? {
          id: `ntf-pub-${post.id}-${Date.now()}`,
          blogId: dispatchedSnapshot.blogId,
          title: 'Scheduled post published',
          body: `"${dispatchedSnapshot.text.slice(0, 64)}" (${res.summaryNote})`,
          category: 'update' as const,
          createdAt: nowIso,
          read: false
        }
      : {
          id: `ntf-fail-${post.id}-${Date.now()}`,
          blogId: dispatchedSnapshot.blogId,
          title: 'Scheduled post failed',
          body: `"${dispatchedSnapshot.text.slice(0, 64)}" failed: ${res.summaryNote}`,
          category: 'unread' as const,
          createdAt: nowIso,
          read: false
        };

    // Persist immediately per post so an interruption never loses completed delivery records,
    // while strictly binding delivery status to the dispatched revision and preserving concurrent reschedules or trashed receipts.
    let persisted: Awaited<ReturnType<typeof runAtomicUserMutation<{ save: true; value: { rescheduleAtIso: string | null; publishedRows: ReturnType<typeof recordPublishedDeliveries> } }>>> = null;
    try {
      persisted = await runAtomicUserMutation(
        repo,
        due.userId,
        async (fresh) => {
          const targetPost = fresh.workspace.plannerPosts.find((p) => p.id === due.postId);
          const revShort = dispatchedRevision.slice(0, 8);
          const receiptPostId = `${due.postId}-rev-${revShort}`;
          let concurrentlyEdited = false;
          let rescheduleAtIso: string | null = null;

          if (targetPost) {
            // Separate connection changes from actual post edits: an unchanged post whose channel
            // disconnected/reconnected mid-flight keeps its delivery status and is NEVER re-queued.
            const livePostOnlyRev = await computePlannerPostRevision(postToRevisionInput(targetPost));
            concurrentlyEdited = livePostOnlyRev !== dispatchedPostOnlyRevision;

            if (concurrentlyEdited) {
              // Preserve the newer edited draft/reschedule intact (do NOT mark the edited caption PUBLISHED)
              // and store a separate immutable historical record for the older dispatched revision!
              const existingReceipt = fresh.workspace.plannerPosts.find((p) => p.id === receiptPostId);
              const mergedRevReceipts = mergeDeliveryResults(
                existingReceipt?.deliveryResults ?? dispatchedSnapshot.deliveryResults,
                res.deliveryResults
              );
              if (existingReceipt) {
                existingReceipt.status = finalStatus;
                existingReceipt.notes = res.summaryNote;
                existingReceipt.deliveryResults = mergedRevReceipts;
              } else {
                fresh.workspace.plannerPosts.push({
                  ...dispatchedSnapshot,
                  id: receiptPostId,
                  status: finalStatus,
                  notes: `Published earlier revision (${revShort}) while a newer draft edit was saved: ${res.summaryNote}`,
                  deliveryResults: mergedRevReceipts
                });
              }
              targetPost.notes = `Earlier revision (${revShort}) was ${finalStatus.toLowerCase()} during edit; this newer draft remains ${targetPost.status}.`;
              if (targetPost.status === 'SCHEDULED') {
                const liveBrand = fresh.workspace.brands.find((b) => b.blogId === targetPost.blogId && !b.deleted);
                if (liveBrand) {
                  rescheduleAtIso =
                    zonedLocalToUtcIso(targetPost.scheduledAt, liveBrand.timezone || 'UTC') ||
                    targetPost.scheduledAt;
                }
              }
            } else {
              if (retryAt) rescheduleAtIso = retryAt;
              targetPost.status = retryAt ? 'SCHEDULED' : finalStatus;
              targetPost.notes = res.summaryNote;
              targetPost.deliveryResults = mergeDeliveryResults(targetPost.deliveryResults, res.deliveryResults);
            }
          } else {
            // Post was moved to trash (or permanently removed) while provider call was in flight:
            // persist accepted receipts onto deletedPosts AND an immutable revision record so restore never double-sends!
            const trashedPost = fresh.workspace.deletedPosts.find((p) => p.id === due.postId);
            if (trashedPost) {
              trashedPost.deliveryResults = mergeDeliveryResults(trashedPost.deliveryResults, res.deliveryResults);
              const trashedPostOnlyRev = await computePlannerPostRevision(postToRevisionInput(trashedPost));
              if (trashedPostOnlyRev === dispatchedPostOnlyRevision) {
                trashedPost.status = finalStatus;
                trashedPost.notes = res.summaryNote;
              }
            }
            const hasAnyPublished = res.deliveryResults.some((d) => d.status === 'PUBLISHED');
            if (hasAnyPublished) {
              const existingRevIdx = fresh.workspace.plannerPosts.findIndex((p) => p.id === receiptPostId);
              const revRecord = {
                ...dispatchedSnapshot,
                id: receiptPostId,
                status: finalStatus,
                notes: `Published revision (${revShort}) recorded after post was moved to trash: ${res.summaryNote}`,
                deliveryResults: mergeDeliveryResults(dispatchedSnapshot.deliveryResults, res.deliveryResults)
              };
              if (existingRevIdx >= 0) fresh.workspace.plannerPosts[existingRevIdx] = revRecord;
              else fresh.workspace.plannerPosts.push(revRecord);
            }
          }

          const publishedRows = recordPublishedDeliveries(fresh.workspace, {
            blogId: dispatchedSnapshot.blogId,
            plannerPostId: due.postId,
            rowIdStem: concurrentlyEdited || !targetPost ? `tp-${due.postId}-${revShort}` : `tp-${due.postId}`,
            text: dispatchedSnapshot.text,
            media: dispatchedSnapshot.media,
            deliveries: res.deliveryResults,
            fallbackIso: nowIso
          });

          if (!retryAt && !fresh.workspace.notifications.some((n) => n.id === notification.id)) {
            fresh.workspace.notifications.unshift(notification);
          }
          fresh.workspace.notifications = capWorkspaceNotifications(fresh.workspace.notifications);
          return { save: true, value: { rescheduleAtIso, publishedRows } };
        },
        { hydration: { chunks: ['plannerPosts', 'deletedPosts'] } }
      );
    } catch (persistErr) {
      // Classify each outbound delivery:
      // - PUBLISHED / UNCONFIRMED / PROCESSING that were NOT durably recorded in progress are UNSAFE
      //   to requeue immediately (requeueing could duplicate a live post or drop an uncertain send).
      // - PROCESSING jobs whose providerJobId WAS durably saved in progress remain safely pollable.
      const isUnrecordedUnsafeDelivery = (d: (typeof res.deliveryResults)[number]): boolean => {
        if (d.status !== 'PUBLISHED' && d.status !== 'UNCONFIRMED' && d.status !== 'PROCESSING') {
          return false;
        }
        if (d.status === 'PROCESSING' && d.providerJobId && savedProgressReceiptKeys.has(receiptKey(d))) {
          return false;
        }
        return !savedProgressReceiptKeys.has(receiptKey(d));
      };
      const unsafeDeliveries = res.deliveryResults.filter(isUnrecordedUnsafeDelivery);
      const hasUnrecordedUnsafeSend = unsafeDeliveries.length > 0;
      const unsafeNetworks = new Set(unsafeDeliveries.map((d) => d.network));
      const dispatchedContentOnlyRevision = await computePlannerPostRevision({
        ...postToRevisionInput(dispatchedSnapshot),
        scheduledAt: ''
      });

      let latestForReconcile = await repo
        .getUserById(due.userId, { chunks: ['plannerPosts'] })
        .catch(() => null);
      const inspectLiveSchedule = async (u: typeof latestForReconcile) => {
        const livePost = u?.workspace.plannerPosts.find((p) => p.id === due.postId) ?? null;
        const liveBrand = livePost
          ? u?.workspace.brands.find((b) => b.blogId === livePost.blogId && !b.deleted) ?? null
          : null;
        const liveRev = livePost ? await computePlannerPostRevision(postToRevisionInput(livePost)) : null;
        const liveContentRev = livePost
          ? await computePlannerPostRevision({ ...postToRevisionInput(livePost), scheduledAt: '' })
          : null;
        const isSameRevision = liveRev === dispatchedPostOnlyRevision;
        // A time-only edit leaves content + unsafe destination unchanged, so releasing it would duplicate the send!
        const stillMatchesUnsafePayload = Boolean(
          livePost &&
            liveContentRev === dispatchedContentOnlyRevision &&
            livePost.networks.some((net) => unsafeNetworks.has(net))
        );
        const liveNextAt =
          livePost?.status === 'SCHEDULED' && liveBrand
            ? zonedLocalToUtcIso(livePost.scheduledAt, liveBrand.timezone || 'UTC') || livePost.scheduledAt
            : null;
        return { livePost, liveBrand, isSameRevision, stillMatchesUnsafePayload, liveNextAt };
      };

      if (hasUnrecordedUnsafeSend) {
        console.error(
          '[scheduler] failed to persist unrecorded/unconfirmed provider delivery receipts; reconciling hold:',
          due.postId,
          persistErr
        );
        let holdConfirmed = false;
        let claimWasLost = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (latestForReconcile) {
            const state = await inspectLiveSchedule(latestForReconcile);
            if (
              state.livePost &&
              state.livePost.status === 'SCHEDULED' &&
              !state.isSameRevision &&
              !state.stillMatchesUnsafePayload &&
              state.liveNextAt
            ) {
              // User replaced content or destinations with a distinct post while this older send failed:
              // preserve the newer schedule without holding it.
              const releasedNewer = await repo.finalizeScheduledPost(
                due.postId,
                claimToken,
                'SCHEDULED',
                state.liveNextAt,
                latestForReconcile.version ?? 0
              );
              estStmts += 1;
              if (releasedNewer) {
                holdConfirmed = true;
                break;
              }
            } else {
              // Use RECONCILE_HOLD so ordinary workspace saves of unrelated posts never rebuild this
              // row back to SCHEDULED until the user explicitly moves/reconciles it in Planner.
              const held = await repo.finalizeScheduledPost(
                due.postId,
                claimToken,
                'RECONCILE_HOLD',
                undefined,
                latestForReconcile.version ?? 0
              );
              estStmts += 1;
              if (held) {
                holdConfirmed = true;
                break;
              }
            }
            latestForReconcile = await repo
              .getUserById(due.userId, { chunks: ['plannerPosts'] })
              .catch(() => null);
          } else {
            const heldFallback = await repo.finalizeScheduledPost(due.postId, claimToken, 'RECONCILE_HOLD');
            estStmts += 1;
            if (heldFallback) {
              holdConfirmed = true;
            } else {
              claimWasLost = true;
            }
            break;
          }
        }
        if (claimWasLost) {
          console.warn('[scheduler] publish claim was lost before reconciliation hold could be written:', due.postId);
          continue;
        }
        if (!holdConfirmed) {
          throw new Error(
            `Failed to hold unrecorded outbound publish for post ${due.postId}: ${
              persistErr instanceof Error ? persistErr.message : String(persistErr)
            }`
          );
        }
      } else {
        console.error(
          '[scheduler] failed to persist retryable/pollable publish outcome; releasing claim with backoff:',
          due.postId,
          persistErr
        );
        let released = false;
        if (latestForReconcile) {
          const state = await inspectLiveSchedule(latestForReconcile);
          if (state.livePost && state.livePost.status === 'SCHEDULED') {
            const targetTime = state.isSameRevision && retryAt ? retryAt : state.liveNextAt ?? undefined;
            const finalized = await repo
              .finalizeScheduledPost(
                due.postId,
                claimToken,
                'SCHEDULED',
                targetTime,
                latestForReconcile.version ?? 0
              )
              .catch(() => false);
            estStmts += 1;
            if (finalized) {
              released = true;
            }
          }
        }
        if (!released) {
          await repo.releaseScheduledPostClaimFromCommittedPost(due.postId, claimToken).catch(() => undefined);
          estStmts += 1;
        }
      }
      failedCount += 1;
      continue;
    }
    estStmts += 13;

    const rescheduleAtIso = persisted?.value?.rescheduleAtIso ?? null;
    if (rescheduleAtIso) {
      await repo.finalizeScheduledPost(due.postId, claimToken, 'SCHEDULED', rescheduleAtIso);
    } else {
      await repo.finalizeScheduledPost(due.postId, claimToken, finalStatus);
    }
    estStmts += 1;

    if (persisted?.value?.publishedRows.length) {
      await repo.upsertPostInventory(due.userId, persisted.value.publishedRows).catch((error: unknown) => {
        console.error('Could not update post inventory from scheduled publish receipts', due.postId, error);
      });
      estStmts += 2;
    }

    if (res.allSucceeded) publishedCount += 1;
    else if (!retryAt) failedCount += 1;
  }

  // 3. Process pending / retryable outbound Comment-to-DM automation deliveries within remaining budget
  const flowLimit = isGlobalCron
    ? Math.max(0, Math.min(10, Math.floor((stmtBudget - estStmts - 3) / 12)))
    : 30;
  const flowSummary =
    !isGlobalCron || estStmts + 3 <= stmtBudget
      ? await processPendingFlowDeliveries({
          repo,
          env,
          onlyUserId: options.onlyUserId,
          limit: Math.max(1, flowLimit),
          nowMs
        })
      : { attempted: 0, delivered: 0, failed: 0, cancelled: 0, ambiguous: 0 };
  estStmts += 3 + flowSummary.attempted * 10;

  // 3.5. Background channel metrics + 24h Stories auto-sync
  let syncedChannelsCount = 0;
  const shouldAutoSync = options.autoSyncStaleChannels ?? (isGlobalCron && Boolean(env));
  if (shouldAutoSync && estStmts + 16 <= stmtBudget) {
    const staleCutoffIso = new Date(nowMs - AUTO_SYNC_INTERVAL_MS).toISOString();
    const staleCreds = await repo.listStaleOAuthCredentials(staleCutoffIso, {
      onlyUserId: options.onlyUserId,
      limit: 4
    });
    estStmts += 1;
    // Finish in-flight work, but never start another sync past the tick budget.
    const syncDeadline = nowMs + (isVpsCron ? 40_000 : 15_000);
    for (const candidate of staleCreds) {
      if (Date.now() >= syncDeadline || estStmts + 15 > stmtBudget) break;
      // Advance updated_at first so a broken/revoked credential rotates to the back of the queue
      // instead of starving every other channel on subsequent cron ticks.
      await repo.touchOAuthCredentialSync(candidate.blogId, candidate.network, nowIso);
      estStmts += 1;
      const owner = await repo.getUserById(candidate.userId, { chunks: 'none' });
      estStmts += 1;
      if (owner && owner.status === 'ACTIVE') {
        const brand = owner.workspace.brands.find((b) => b.blogId === candidate.blogId && !b.deleted);
        if (brand && brand.connections[candidate.network]?.connected) {
          touchedUserIds.add(owner.userId);
          const scratch = structuredClone(owner.workspace);
          const scratchBrand = scratch.brands.find((b) => b.blogId === candidate.blogId && !b.deleted);
          if (scratchBrand) {
            const syncResult = await syncBrandChannelMetrics({
              repo,
              env,
              workspace: scratch,
              brand: scratchBrand,
              onlyNetwork: candidate.network
            }).catch(() => null);
            if (syncResult && (syncResult.syncedNetworks.length > 0 || syncResult.skippedNetworks.length > 0)) {
              const commitRes = await runAtomicUserMutation(
                repo,
                owner.userId,
                (fresh) => {
                  mergeSyncedBrandState(fresh.workspace, scratch, candidate.blogId, [candidate.network], owner.workspace.adCampaigns, brand.connections);
                  const freshBrand = fresh.workspace.brands.find((b) => b.blogId === candidate.blogId && !b.deleted);
                  let emitted: GeneratedAlert[] = [];
                  if (freshBrand) {
                    const evaluatedAt = Date.now();
                    emitted = evaluateBrandAlerts({
                      workspace: fresh.workspace,
                      brand: freshBrand,
                      nowMs: evaluatedAt
                    });
                    recordAlertsInWorkspace(fresh.workspace, freshBrand, emitted, new Date(evaluatedAt).toISOString());
                  }
                  return { save: true, value: { emitted, config: resolveBrandAlertConfig(freshBrand) } };
                },
                { initialUser: owner, hydration: { chunks: 'none' } }
              );
              estStmts += 12;
              if (syncResult.syncedNetworks.includes(candidate.network)) {
                syncedChannelsCount += 1;
              }
              if (commitRes?.value?.emitted.length) {
                await dispatchExternalAlerts({
                  env,
                  ownerEmail: owner.email,
                  brand: scratchBrand,
                  config: commitRes.value.config,
                  alerts: commitRes.value.emitted
                }).catch(() => undefined);
              }
            }
          }
        }
      }
    }
  }

  if (options.pruneExpired && !prunedRecords) {
    if (estStmts + 15 <= stmtBudget) {
      prunedRecords = await repo.pruneExpiredRecords(WEB_EVENT_RETENTION_DAYS);
      estStmts += 15;
    } else {
      await repo.recordRetentionPruneDeferred();
      estStmts += 2;
    }
  }

  return {
    checkedUsers: typeof options.onlyUserId === 'number' ? 1 : touchedUserIds.size,
    publishedCount,
    failedCount,
    enqueuedAutoListPosts,
    expiredTrialsCount,
    deliveredFlowReplies: flowSummary.delivered,
    failedFlowReplies: flowSummary.failed,
    syncedChannelsCount,
    ...(isVpsCron ? { hasDuePostBacklog: stoppedWithDuePosts || duePosts.length >= maxDuePostsThisTick } : {}),
    maintenance,
    prunedRecords,
    executedAt: nowIso
  };
}
