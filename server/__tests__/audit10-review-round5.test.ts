import * as socialSync from '../services/socialSync.js';
import { WorkspaceConflictError } from '../types.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildApp } from '../app.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { sha256Hex } from '../security/crypto.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision
} from '../services/plannerRevision.js';
import { mergeDeliveryResults, publishPostToConnectedNetworks } from '../services/socialPublish.js';
import {
  recordPendingNoWriteApprovalRelease
} from '../services/sync/remoteAdCampaigns.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { createFileSqliteD1Adapter } from '../storage/sqliteD1Adapter.js';
import type { D1DatabaseLike, D1PreparedStatementLike, PlannerPost, ReviewTask } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { installVerificationTokenCapture, verifyAndIssueTestApiToken } from './testBrowserApp.js';

installVerificationTokenCapture();

const ORIGIN = 'http://127.0.0.1:4000';
const ENC_KEY = 'audit10_round5_encryption_key_32chars!';
const ENC_KEY_NEXT = 'audit10_round5_next_primary_key_32char';

type App = Awaited<ReturnType<typeof buildApp>>;

function browserHeaders(cookie: string): Record<string, string> {
  return { cookie, origin: ORIGIN };
}

async function registerVerifiedUser(app: App, email: string) {
  const password = 'Round5StrongPass1!';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Round5 User', password }
  });
  expect(reg.statusCode).toBe(200);
  const cookie = extractCookie(reg.headers['set-cookie']);
  const apiToken = await verifyAndIssueTestApiToken({ app, cookie, email, password, origin: ORIGIN });
  return {
    cookie,
    bearer: { authorization: `Bearer ${apiToken}` },
    userId: Number(reg.json().user.userId),
    blogId: Number(reg.json().primaryBlogId),
    email
  };
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
}

function wrapCountingDb(inner: D1DatabaseLike) {
  let totalStatements = 0;
  const wrapStmt = (stmt: D1PreparedStatementLike): D1PreparedStatementLike =>
    ({
      bind(...values: unknown[]) {
        return wrapStmt(stmt.bind(...values));
      },
      async first<T = Record<string, unknown>>() {
        totalStatements += 1;
        return stmt.first<T>();
      },
      async all<T = Record<string, unknown>>() {
        totalStatements += 1;
        return stmt.all<T>();
      },
      async run() {
        totalStatements += 1;
        return stmt.run();
      },
      _inner: stmt
    }) as D1PreparedStatementLike & { _inner: D1PreparedStatementLike };
  const db: D1DatabaseLike = {
    prepare(query: string) {
      return wrapStmt(inner.prepare(query));
    },
    async batch(statements: D1PreparedStatementLike[]) {
      totalStatements += statements.length;
      return inner.batch(
        statements.map((s) => (s as D1PreparedStatementLike & { _inner?: D1PreparedStatementLike })._inner ?? s)
      );
    },
    async exec(query: string) {
      totalStatements += 1;
      return inner.exec(query);
    }
  };
  return {
    db,
    count: () => totalStatements,
    reset: () => {
      totalStatements = 0;
    }
  };
}

function adReviewTask(blogId: number, email: string, patch: Partial<ReviewTask>): ReviewTask {
  return {
    id: 'tsk_r5',
    blogId,
    postId: '',
    postText: 'Pause campaign',
    network: 'metaAds',
    scheduledAt: new Date().toISOString(),
    requesterEmail: email,
    assigneeEmail: email,
    direction: 'received',
    status: 'APPROVED',
    approvedVia: 'human_session',
    actionKind: 'ad_campaign_update',
    reviewerNote: '',
    createdAt: new Date().toISOString(),
    ...patch
  } as ReviewTask;
}

describe('PR #241 CodeRabbit round-5 review follow-ups', { timeout: 30000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('R5 approvals: a reconciliation request never approves, and an operator release needs confirmed no-write evidence for that exact attempt', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'voution-approval-recovery-'));
    const file = join(dir, 'platform.sqlite');
    let handle = createFileSqliteD1Adapter(file);
    let repo = new D1PlatformRepository(handle.db);
    let app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    onTestFinished(async () => {
      await app.close();
      handle.checkpointAndClose();
      await rm(dir, { recursive: true, force: true });
    });
    const owner = await registerVerifiedUser(app, 'r5-approvals@voution.test');

    const claimIso = '2026-12-01T00:00:00.000Z';
    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.adCampaigns.push({
      id: 'cmp_r5',
      blogId: owner.blogId,
      name: 'R5 Campaign',
      platform: 'metaAds',
      status: 'ACTIVE',
      dailyBudget: 100,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: null,
      objective: 'OUTCOME_TRAFFIC',
      source: 'imported',
      activeStatusOps: ['op_r5'],
      activeBudgetOps: ['op_other_budget'],
      budgetOverlapDetected: true
    });
    seed.workspace.reviewTasks.unshift(
      adReviewTask(owner.blogId, owner.email, { id: 'tsk_r5_pending', status: 'PENDING', approvedVia: undefined }),
      adReviewTask(owner.blogId, owner.email, {
        id: 'tsk_r5_reserved',
        actionPayload: { campaignId: 'cmp_r5', nextStatus: 'PAUSED' },
        consumedAt: claimIso,
        pendingOpToken: 'op_r5',
        executionDetail: 'Reserved for REST ad campaign update.'
      })
    );
    await repo.saveUser(seed);

    const release = (taskId: string) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v2/tasks/${taskId}`,
        headers: browserHeaders(owner.cookie),
        payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
      });
    const loadTask = async (taskId: string) =>
      (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;

    // [12] No reservation exists on a pending task: the request must not fall through to approval.
    const noReservation = await release('tsk_r5_pending');
    expect(noReservation.statusCode).toBe(409);
    expect(noReservation.json().code).toBe('NO_RESERVATION_TO_RELEASE');
    const stillPending = await loadTask('tsk_r5_pending');
    expect(stillPending.status).toBe('PENDING');
    expect(stillPending.approvedVia).toBeUndefined();
    expect(stillPending.decidedAt).toBeUndefined();

    // [13] The pre-dispatch marker alone is not proof of "no write": stays held.
    const markerOnly = await release('tsk_r5_reserved');
    expect(markerOnly.statusCode).toBe(409);
    expect(markerOnly.json().code).toBe('TASK_ALREADY_EXECUTED');
    expect((await loadTask('tsk_r5_reserved')).consumedAt).toBe(claimIso);

    // [13] Evidence recorded for a different attempt (other claim time / other op token) is refused.
    await recordPendingNoWriteApprovalRelease(repo, owner.userId, 'tsk_r5_reserved', {
      claimIso: '2000-01-01T00:00:00.000Z',
      opToken: 'op_r5',
      reservationDetail: 'Reserved for REST ad campaign update.'
    });
    expect((await release('tsk_r5_reserved')).statusCode).toBe(409);
    await recordPendingNoWriteApprovalRelease(repo, owner.userId, 'tsk_r5_reserved', {
      claimIso,
      opToken: 'op_someone_else',
      reservationDetail: 'Reserved for REST ad campaign update.'
    });
    expect((await release('tsk_r5_reserved')).statusCode).toBe(409);
    expect((await loadTask('tsk_r5_reserved')).pendingOpToken).toBe('op_r5');

    // [13] Matching confirmed no-write evidence for this exact attempt releases the reservation.
    const recorded = await recordPendingNoWriteApprovalRelease(repo, owner.userId, 'tsk_r5_reserved', {
      claimIso,
      opToken: 'op_r5',
      reservationDetail: 'Reserved for REST ad campaign update.'
    });
    expect(recorded).toBe(true);
    await app.close();
    handle.checkpointAndClose();
    handle = createFileSqliteD1Adapter(file);
    repo = new D1PlatformRepository(handle.db);
    app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    expect((await loadTask('tsk_r5_reserved')).noWriteEvidence).toMatchObject({ claimIso, opToken: 'op_r5' });
    const released = await release('tsk_r5_reserved');
    expect(released.statusCode).toBe(200);
    expect(released.json().reservationReleased).toBe(true);
    const afterRelease = await loadTask('tsk_r5_reserved');
    expect(afterRelease.consumedAt).toBeUndefined();
    expect(afterRelease.pendingOpToken).toBeUndefined();
    expect(afterRelease.noWriteEvidence).toBeUndefined();

    // [11] Releasing a status-only operation must not clear another operation's budget overlap flag.
    const cmp = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === 'cmp_r5')!;
    expect(cmp.activeStatusOps).toEqual([]);
    expect(cmp.activeBudgetOps).toEqual(['op_other_budget']);
    expect(cmp.budgetOverlapDetected).toBe(true);

  });

  it('R5 approvals: an in-flight ad update cannot be released, an ambiguous outcome stays consumed, and recovering a status-only attempt keeps the budget overlap flag', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r5-inflight@voution.test');

    const adId = `meta-${owner.blogId}-r5_flight`;
    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.user.approvedMcpScopes = ['mcp:brands:read', 'mcp:ads:read', 'mcp:ads:write'];
    seed.workspace.adCampaigns.push({
      id: adId,
      blogId: owner.blogId,
      platform: 'metaAds',
      externalId: 'r5_flight',
      source: 'imported',
      name: 'In-flight Campaign',
      status: 'ACTIVE',
      dailyBudget: 50_000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: null,
      objective: 'OUTCOME_TRAFFIC',
      currency: 'IDR'
    });
    await repo.saveUser(seed);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'ads_tok_r5',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_r5',
      accountHandle: 'Ad Acct',
      updatedAt: new Date().toISOString()
    });

    const requestAndApprove = async (rpcId: number) => {
      const req = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: owner.bearer,
        payload: {
          jsonrpc: '2.0',
          id: rpcId,
          method: 'tools/call',
          params: { name: 'request_ad_campaign_approval', arguments: { campaignId: adId, nextStatus: 'PAUSED' } }
        }
      });
      const taskId = JSON.parse(req.json().result.content[0].text).taskId as string;
      const approve = await app.inject({
        method: 'PATCH',
        url: `/api/v2/tasks/${taskId}`,
        headers: browserHeaders(owner.cookie),
        payload: { status: 'APPROVED' }
      });
      expect(approve.statusCode).toBe(200);
      return taskId;
    };
    const loadTask = async (taskId: string) =>
      (await repo.getUserById(owner.userId))!.workspace.reviewTasks.find((t) => t.id === taskId)!;

    const adTaskId = await requestAndApprove(1);

    let providerCalls = 0;
    let providerRejects = false;
    let signalDispatched!: () => void;
    const dispatched = new Promise<void>((resolve) => {
      signalDispatched = resolve;
    });
    let finishProviderCall!: (res: Response) => void;
    const heldProviderCall = new Promise<Response>((resolve) => {
      finishProviderCall = resolve;
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('r5_flight')) {
        providerCalls += 1;
        if (providerCalls === 1) {
          signalDispatched();
          return heldProviderCall;
        }
        if (providerRejects) return Response.json({ success: false, error: { message: 'Rejected by test provider' } });
        // Ambiguous: HTTP 200 without success:true
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    });

    const inFlight = app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    await dispatched;

    // [13] The provider call is still in flight: the reservation must not be releasable.
    const releaseInFlight = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${adTaskId}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(releaseInFlight.statusCode).toBe(409);
    expect(releaseInFlight.json().code).toBe('TASK_ALREADY_EXECUTED');
    expect((await loadTask(adTaskId)).consumedAt).toBeTruthy();

    finishProviderCall(new Response(JSON.stringify({}), { status: 200 }));
    expect((await inFlight).statusCode).toBe(502);
    const afterAmbiguous = await loadTask(adTaskId);
    expect(afterAmbiguous.consumedAt).toBeTruthy();
    expect(afterAmbiguous.executionDetail).toContain('Unconfirmed');

    // The same approval cannot dispatch a second provider write.
    const callsBeforeRetry = providerCalls;
    const blindRetry = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    expect(blindRetry.statusCode).toBe(403);
    expect(blindRetry.json().code).toBe('APPROVAL_REQUIRED');
    expect(providerCalls).toBe(callsBeforeRetry);

    const rejectedTask = await requestAndApprove(3);
    const saveNormally = repo.saveUser.bind(repo);
    let cleanupFailures = 0;
    const saveSpy = vi.spyOn(repo, 'saveUser').mockImplementation(async (user, options) => {
      const task = user.workspace.reviewTasks.find((item) => item.id === rejectedTask);
      if (task?.executionDetail?.startsWith('Upstream rejected (no write):')) {
        cleanupFailures += 1;
        throw new Error('Simulated failure while clearing the reservation');
      }
      await saveNormally(user, options);
    });
    providerRejects = true;
    const rejected = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    saveSpy.mockRestore();
    providerRejects = false;
    expect(cleanupFailures).toBe(3);
    expect(rejected.statusCode).toBe(503);
    expect(rejected.json()).toMatchObject({ code: 'APPROVAL_RELEASE_PENDING', confirmedNoWrite: true });
    const savedEvidence = await loadTask(rejectedTask);
    expect(savedEvidence.noWriteEvidence).toEqual({
      claimIso: savedEvidence.consumedAt,
      reservationDetail: savedEvidence.executionDetail,
      opToken: savedEvidence.pendingOpToken
    });
    const recovered = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${rejectedTask}`,
      headers: browserHeaders(owner.cookie),
      payload: { status: 'APPROVED', releaseUnfinishedReservation: true }
    });
    expect(recovered.json().reservationReleased).toBe(true);

    // [11] A recovered confirmed-no-write status-only attempt must not clear the budget overlap
    // flag that still protects another in-flight budget operation.
    const healTaskId = await requestAndApprove(2);
    const healClaim = '2026-12-02T00:00:00.000Z';
    const heal = (await repo.getUserById(owner.userId))!;
    const healTask = heal.workspace.reviewTasks.find((t) => t.id === healTaskId)!;
    healTask.consumedAt = healClaim;
    healTask.pendingOpToken = 'adop_healed';
    healTask.executionDetail = 'Reserved for REST ad campaign update.';
    const healCmp = heal.workspace.adCampaigns.find((c) => c.id === adId)!;
    healCmp.activeStatusOps = ['adop_healed'];
    healCmp.statusOverlapDetected = false;
    healCmp.activeBudgetOps = ['adop_budget_inflight'];
    healCmp.budgetOverlapDetected = true;
    await repo.saveUser(heal);
    await recordPendingNoWriteApprovalRelease(repo, owner.userId, healTaskId, {
      claimIso: healClaim,
      opToken: 'adop_healed',
      reservationDetail: 'Reserved for REST ad campaign update.'
    });

    await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/${adId}`,
      headers: owner.bearer,
      payload: { status: 'PAUSED' }
    });
    const cmpAfterHeal = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find((c) => c.id === adId)!;
    expect(cmpAfterHeal.activeStatusOps ?? []).not.toContain('adop_healed');
    expect(cmpAfterHeal.activeBudgetOps).toEqual(['adop_budget_inflight']);
    expect(cmpAfterHeal.budgetOverlapDetected).toBe(true);

    await app.close();
  });

  it('requires both TikTok publish grants and runs provider sync once across a save conflict (#227, #230)', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN,
      TIKTOK_CLIENT_KEY: 'client', TIKTOK_CLIENT_SECRET: 'secret'
    });
    const owner = await registerVerifiedUser(app, 'sync-tiktok@voution.test');
    let scope = 'video.list,video.upload';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      Response.json(urlOf(input).includes('/oauth/token/')
        ? { access_token: 'token', open_id: 'account', scope }
        : { data: { user: { display_name: 'Customer', follower_count: 12 } } })
    );
    const connect = async () => {
      const auth = await app.inject({
        method: 'GET', url: `/api/v2/oauth/tiktok/authorize?blogId=${owner.blogId}&mode=popup`,
        headers: { cookie: owner.cookie }
      });
      expect(auth.statusCode).toBe(200);
      const query = new URL(auth.json().data.authorizeUrl).searchParams;
      expect(query.get('scope')?.split(',')).toEqual(expect.arrayContaining(['video.publish', 'video.upload']));
      return app.inject({
        method: 'GET', url: '/api/v2/oauth/tiktok/callback?code=fixture&state=' + encodeURIComponent(query.get('state')!),
        headers: { cookie: owner.cookie + '; ' + extractCookie(auth.headers['set-cookie']) }
      });
    };
    expect((await connect()).body).toContain('video.publish');
    expect(await repo.getOAuthCredential(owner.blogId, 'tiktok')).toBeNull();
    scope += ',video.publish';
    const sync = vi.spyOn(socialSync, 'syncSingleChannel').mockImplementation(async ({ brand }) => {
      brand.connections.tiktok.accountHandle = '@synced';
      vi.spyOn(repo, 'saveUser').mockRejectedValueOnce(new WorkspaceConflictError(owner.userId));
      return null;
    });
    expect((await connect()).body).toContain('&quot;ok&quot;:true');
    expect(sync).toHaveBeenCalledTimes(1);
    expect((await repo.getUserById(owner.userId))!.workspace.brands[0].connections.tiktok.accountHandle).toBe('@synced');
    await app.close();
  });

  it('R5 OAuth [14]: reconnecting a channel to another account closes the previous account before the connection identity is replaced', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: ENC_KEY,
      PUBLIC_APP_URL: ORIGIN,
      X_CLIENT_ID: 'tw_cid',
      X_CLIENT_SECRET: 'tw_csec'
    });
    const owner = await registerVerifiedUser(app, 'r5-reconnect@voution.test');

    let providerUser = { id: 'tw_A', username: 'account_a' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: `tok_${providerUser.id}`, expires_in: 7200 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/2/users/me')) {
        return new Response(JSON.stringify({ data: providerUser }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 500 });
    });
    const connect = async () => {
      const auth = await app.inject({
        method: 'GET',
        url: `/api/v2/oauth/twitter/authorize?blogId=${owner.blogId}&mode=popup`,
        headers: { cookie: owner.cookie }
      });
      expect(auth.statusCode).toBe(200);
      const stateCookie = extractCookie(auth.headers['set-cookie']);
      const state = new URL(String(auth.json().data.authorizeUrl)).searchParams.get('state')!;
      const cb = await app.inject({
        method: 'GET',
        url: `/api/v2/oauth/twitter/callback?code=tw_code&state=${encodeURIComponent(state)}`,
        headers: { cookie: `${owner.cookie}; ${stateCookie}` }
      });
      expect(cb.body).toContain('&quot;ok&quot;:true');
    };

    await connect();
    const blogKey = String(owner.blogId);
    const seeded = (await repo.getUserById(owner.userId))!;
    expect(seeded.workspace.brands[0].connections.twitter.accountId).toBe('tw_A');
    // A row measured for account A before per-account attribution existed (no accountId).
    seeded.workspace.metricsSeries[blogKey] ??= {};
    seeded.workspace.metricsSeries[blogKey].twitter = [
      { date: '2026-11-01', impressions: 111, reach: 99, followers: 10, interactions: 5, clicks: 1 }
    ];
    await repo.saveUser(seeded);

    providerUser = { id: 'tw_B', username: 'account_b' };
    await connect();

    const after = (await repo.getUserById(owner.userId))!;
    expect(after.workspace.brands[0].connections.twitter.accountId).toBe('tw_B');
    const legacyRow = after.workspace.metricsSeries[blogKey].twitter.find((r) => r.date === '2026-11-01')!;
    expect(legacyRow.accountId).toBe('tw_A');
    const accounts = after.workspace.metricAccounts?.[blogKey]?.twitter ?? [];
    expect(accounts.find((a) => a.accountId === 'tw_A')?.endedAt).toBeTruthy();
    const current = accounts.find((a) => a.accountId === 'tw_B');
    expect(current).toBeTruthy();
    expect(current?.endedAt).toBeUndefined();

    await app.close();
  });

  it('R5 storage [18][19]: a failed local-file save keeps the reset link retryable across an overlapping prune and never restores a credential removed by a concurrent disconnect', async () => {
    let parkNextFlush = false;
    let rejectParked: ((err: Error) => void) | null = null;
    const repo = new MemoryPlatformRepository(undefined, () => {
      if (parkNextFlush) {
        parkNextFlush = false;
        return new Promise<void>((_resolve, reject) => {
          rejectParked = reject;
        });
      }
      return Promise.resolve();
    });
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r5-localfile@voution.test');

    // [18] prune overlaps a reset save whose snapshot write then fails
    const resetToken = 'r5_prune_race_reset_tok';
    const resetHash = await sha256Hex(resetToken);
    await repo.createPasswordReset({
      tokenHash: resetHash,
      userId: owner.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      used: false,
      createdAt: new Date().toISOString()
    });
    parkNextFlush = true;
    const pendingReset = app.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: resetToken, newPassword: 'RecoveredPassword1!' }
    });
    await vi.waitFor(() => expect(rejectParked).not.toBeNull());
    const prune = repo.pruneExpiredRecords();
    await new Promise((r) => setImmediate(r));
    rejectParked!(new Error('ENOSPC: disk full'));
    rejectParked = null;
    expect((await pendingReset).statusCode).toBe(500);
    await prune;
    expect((await repo.getPasswordReset(resetHash))?.used).toBe(false);
    const retriedReset = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: resetToken, newPassword: 'RecoveredPassword1!' }
    });
    expect(retriedReset.statusCode).toBe(200);

    // [19] disconnect overlaps a credential-upsert save whose snapshot write then fails
    const credential = (accountId: string) => ({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter' as const,
      accessToken: `tok_${accountId}`,
      refreshToken: null,
      expiresAt: null,
      accountId,
      accountHandle: `@${accountId}`,
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential(credential('tw_A'));
    const userRow = (await repo.getUserById(owner.userId))!;
    parkNextFlush = true;
    const pendingSave = repo.saveUser(userRow, { upsertOAuthCredential: credential('tw_B') });
    const pendingSaveOutcome = pendingSave.then(
      () => 'saved',
      () => 'failed'
    );
    await vi.waitFor(() => expect(rejectParked).not.toBeNull());
    let readFinished = false;
    const duringSave = repo.getOAuthCredential(owner.blogId, 'twitter').then((value) => {
      readFinished = true;
      return value;
    });
    const disconnect = repo.deleteOAuthCredential(owner.blogId, 'twitter');
    await new Promise((r) => setImmediate(r));
    const finishedBeforeFlush = readFinished;
    rejectParked!(new Error('ENOSPC: disk full'));
    rejectParked = null;
    expect(await pendingSaveOutcome).toBe('failed');
    expect(finishedBeforeFlush).toBe(false);
    expect((await duringSave)?.accountId).toBe('tw_A');
    await disconnect;
    expect(await repo.getOAuthCredential(owner.blogId, 'twitter')).toBeNull();

    // A concurrent replacement survives the failed save as well.
    await repo.saveOAuthCredential(credential('tw_A'));
    const userRow2 = (await repo.getUserById(owner.userId))!;
    parkNextFlush = true;
    const pendingSave2 = repo.saveUser(userRow2, { upsertOAuthCredential: credential('tw_B') }).then(
      () => 'saved',
      () => 'failed'
    );
    await vi.waitFor(() => expect(rejectParked).not.toBeNull());
    const replace = repo.saveOAuthCredential(credential('tw_C'));
    await new Promise((r) => setImmediate(r));
    rejectParked!(new Error('ENOSPC: disk full'));
    rejectParked = null;
    expect(await pendingSave2).toBe('failed');
    await replace;
    expect((await repo.getOAuthCredential(owner.blogId, 'twitter'))?.accountId).toBe('tw_C');

    await app.close();
  });

  it('drains a durable verification backlog with overdue pruning and newly discovered tokens in one bounded cron tick', async () => {
    const { db: rawDb } = createSqliteD1Adapter();
    const counting = wrapCountingDb(rawDb);
    const repo = new D1PlatformRepository(counting.db);
    await repo.ensureReady();
    for (let i = 0; i < 20; i += 1) {
      const step = await repo.runMaintenanceStep();
      if (step.completed) break;
    }
    const nowIso = new Date().toISOString();
    for (let i = 0; i < 13; i += 1) {
      await rawDb
        .prepare(
          'INSERT INTO pending_token_invalidations (dedup_key, kind, token, created_at) VALUES (?, ?, ?, ?)'
        )
        .bind(`verification:vrf_r5_${i}`, 'verification', `vrf_r5_${i}`, nowIso)
        .run();
    }
    const queued = async () =>
      Number(
        (await rawDb.prepare('SELECT COUNT(*) AS cnt FROM pending_token_invalidations').first<{ cnt: number }>())?.cnt
      );

    const checkpoint = { indexCompleted: true, invoicesMigrated: true, scrubWorkspacesCompleted: true };
    await rawDb.prepare(
      "UPDATE platform_meta SET value_json = ? WHERE key = 'index_backfill_v4'"
    ).bind(JSON.stringify(checkpoint)).run();
    await rawDb.prepare(
      `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, created_at)
       VALUES ('finding-241', 1, 'fixture', 'fixture', 'pageview', ?, 'page_view', ?)`
    ).bind('/activate-user?token=vrf_new_fixture', nowIso).run();

    counting.reset();
    const first = await runScheduledJobs(repo, undefined, { pruneExpired: true, autoSyncStaleChannels: false });
    expect(counting.count()).toBeLessThan(50);
    expect(first.prunedRecords).toBeDefined();
    expect(first.maintenance?.scrubbedWebEvents).toBe(1);
    expect(first.maintenance?.pendingInvalidationsRemaining).toBe(4);
    expect(await queued()).toBe(4);

    for (let i = 0; i < 5 && (await queued()) > 0; i += 1) {
      counting.reset();
      await repo.runMaintenanceStep({ drainLimit: 10 });
      expect(counting.count()).toBeLessThanOrEqual(34);
    }
    expect(await queued()).toBe(0);
  });

  it('R5 key rotation [9]: verifyStoredCredentialEncryption reports values the primary key alone cannot decrypt', async () => {
    const { db } = createSqliteD1Adapter();
    const oldRepo = new D1PlatformRepository(db, { encryptionKey: ENC_KEY });
    const app = await buildApp(oldRepo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r5-rotation@voution.test');
    await oldRepo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_tok_rotation',
      refreshToken: 'tw_refresh_rotation',
      expiresAt: null,
      accountId: 'tw_rot',
      accountHandle: '@rot',
      updatedAt: new Date().toISOString()
    });
    await app.close();
    expect((await oldRepo.verifyStoredCredentialEncryption()).notOnPrimaryKey.oauthCredentials).toBe(0);

    // New primary key with the old key as fallback: readable, but NOT yet safe to drop the fallback.
    const rotating = new D1PlatformRepository(db, { encryptionKey: ENC_KEY_NEXT, previousEncryptionKeys: [ENC_KEY] });
    expect((await rotating.getOAuthCredential(owner.blogId, 'twitter'))?.accessToken).toBe('tw_tok_rotation');
    const before = await rotating.verifyStoredCredentialEncryption();
    expect(before.notOnPrimaryKey.oauthCredentials).toBe(1);
    expect(before.checked).toBeGreaterThanOrEqual(2);

    const updated = await rotating.reencryptStoredCredentials();
    expect(updated.oauthCredentialsUpdated).toBe(1);
    expect((await rotating.verifyStoredCredentialEncryption()).notOnPrimaryKey).toEqual({
      oauthCredentials: 0,
      totpSecrets: 0,
      oauthApps: 0
    });

    // With the fallback removed the check still passes and the credential still decrypts.
    const primaryOnly = new D1PlatformRepository(db, { encryptionKey: ENC_KEY_NEXT });
    expect((await primaryOnly.verifyStoredCredentialEncryption()).notOnPrimaryKey.oauthCredentials).toBe(0);
    expect((await primaryOnly.getOAuthCredential(owner.blogId, 'twitter'))?.accessToken).toBe('tw_tok_rotation');

    // A value left as plaintext is counted too (fail closed).
    await db
      .prepare('UPDATE oauth_credentials SET refresh_token = ? WHERE blog_id = ? AND network = ?')
      .bind('plain_legacy_refresh', owner.blogId, 'twitter')
      .run();
    expect((await primaryOnly.verifyStoredCredentialEncryption()).notOnPrimaryKey.oauthCredentials).toBe(1);
  });

  it('R5 publishing [10][16]: another account\'s receipt is never reused as progress or allowed to hide the current account\'s failure, and is kept as history', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r5-accounts@voution.test');

    const setAccount = async (network: 'threads' | 'twitter', accountId: string) => {
      const row = (await repo.getUserById(owner.userId))!;
      row.workspace.brands[0].connections[network].connected = true;
      row.workspace.brands[0].connections[network].accountId = accountId;
      await repo.saveUser(row);
      await repo.saveOAuthCredential({
        blogId: owner.blogId,
        userId: owner.userId,
        network,
        accessToken: `tok_${accountId}`,
        refreshToken: null,
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        accountId,
        accountHandle: `@${accountId}`,
        updatedAt: new Date().toISOString()
      });
      return (await repo.getUserById(owner.userId))!.workspace;
    };
    const attemptedAt = new Date(Date.now() - 60_000).toISOString();
    const basePost = (network: 'threads' | 'twitter', id: string): PlannerPost => ({
      id,
      blogId: owner.blogId,
      text: 'Round 5 cross-account retry',
      firstComment: '',
      scheduledAt: attemptedAt,
      networks: [network],
      status: 'FAILED',
      media: [],
      notes: ''
    });

    let threadsCalls = 0;
    let tweetCalls = 0;
    let tweetStatus = 403;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.includes('graph.threads.net')) {
        threadsCalls += 1;
        return new Response(JSON.stringify({ id: url.includes('threads_publish') ? 'th_b_post' : 'th_b_container' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/2/tweets')) {
        tweetCalls += 1;
        return new Response(JSON.stringify(tweetStatus === 201 ? { data: { id: 'tw_new' } } : { detail: 'Forbidden' }), {
          status: tweetStatus,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    // [16] Threads completed on account A; the brand is now connected to account B.
    const threadsWorkspace = await setAccount('threads', 'th_B');
    const threadsRes = await publishPostToConnectedNetworks({
      repo,
      workspace: threadsWorkspace,
      post: {
        ...basePost('threads', 'pln_r5_threads'),
        deliveryResults: [
          {
            network: 'threads',
            status: 'PUBLISHED',
            detail: 'Posted live on account A',
            attemptedAt,
            accountId: 'th_A',
            providerPostId: 'th_a_post',
            threadPartIds: ['th_a_post'],
            acceptedParts: ['text']
          }
        ]
      }
    });
    expect(threadsCalls).toBeGreaterThan(0);
    const threadsReceipt = threadsRes.deliveryResults.find((d) => d.network === 'threads')!;
    expect(threadsReceipt.status).toBe('PUBLISHED');
    expect(threadsReceipt.accountId).toBe('th_B');
    expect(threadsReceipt.threadPartIds ?? []).not.toContain('th_a_post');
    expect(threadsReceipt.providerPostId).not.toBe('th_a_post');
    expect(threadsReceipt.supersededAccountReceipts?.map((r) => r.accountId)).toEqual(['th_A']);

    // [10] Twitter was published on account A; account B rejects the unchanged retry.
    const receiptA = {
      network: 'twitter' as const,
      status: 'PUBLISHED' as const,
      detail: 'Posted live on account A',
      attemptedAt,
      accountId: 'tw_A',
      providerPostId: 'tw_a_post',
      acceptedParts: ['text']
    };
    const twitterWorkspaceB = await setAccount('twitter', 'tw_B');
    const failedOnB = await publishPostToConnectedNetworks({
      repo,
      workspace: twitterWorkspaceB,
      post: { ...basePost('twitter', 'pln_r5_twitter'), deliveryResults: [receiptA] }
    });
    expect(tweetCalls).toBe(1);
    expect(failedOnB.allSucceeded).toBe(false);
    const failedReceipt = failedOnB.deliveryResults.find((d) => d.network === 'twitter')!;
    expect(failedReceipt.status).toBe('FAILED');
    expect(failedReceipt.accountId).toBe('tw_B');
    expect(failedReceipt.supersededAccountReceipts?.[0]).toMatchObject({
      status: 'PUBLISHED',
      accountId: 'tw_A',
      providerPostId: 'tw_a_post'
    });

    // What callers persist: B's failure is the current result, A's delivery stays as history.
    const stored = mergeDeliveryResults([receiptA], failedOnB.deliveryResults);
    expect(stored).toHaveLength(1);
    expect(stored[0].status).toBe('FAILED');
    expect(stored[0].accountId).toBe('tw_B');
    expect(stored[0].supersededAccountReceipts?.[0]?.accountId).toBe('tw_A');

    const ownerWithHistory = (await repo.getUserById(owner.userId))!;
    ownerWithHistory.workspace.plannerPosts.push({
      ...basePost('twitter', 'pln_r5_missing_credential'),
      deliveryResults: [receiptA]
    });
    await repo.saveUser(ownerWithHistory);
    await repo.deleteOAuthCredential(owner.blogId, 'twitter');
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/pln_r5_missing_credential',
      headers: browserHeaders(owner.cookie),
      payload: { status: 'PUBLISHED' }
    });
    expect(missing.statusCode).toBe(200);
    const persisted = (await repo.getUserById(owner.userId))!.workspace.plannerPosts
      .find((item) => item.id === 'pln_r5_missing_credential');
    expect(persisted?.deliveryResults).toMatchObject([{
      accountId: 'tw_B',
      status: 'FAILED',
      supersededAccountReceipts: [{ accountId: 'tw_A', status: 'PUBLISHED', providerPostId: 'tw_a_post' }]
    }]);
    expect(tweetCalls).toBe(1);
    // Same-account (or unknown-account) failures still never overwrite a confirmed delivery.
    expect(
      mergeDeliveryResults([receiptA], [{ network: 'twitter', status: 'FAILED', detail: 'x', attemptedAt, accountId: 'tw_A' }])[0]
        .status
    ).toBe('PUBLISHED');
    expect(
      mergeDeliveryResults([receiptA], [{ network: 'twitter', status: 'FAILED', detail: 'x', attemptedAt }])[0].status
    ).toBe('PUBLISHED');

    // An unchanged retry after switching back to account A skips the confirmed delivery.
    const twitterWorkspaceA = await setAccount('twitter', 'tw_A');
    tweetStatus = 201;
    const backOnA = await publishPostToConnectedNetworks({
      repo,
      workspace: twitterWorkspaceA,
      post: { ...basePost('twitter', 'pln_r5_twitter'), deliveryResults: stored }
    });
    expect(tweetCalls).toBe(1);
    expect(backOnA.allSucceeded).toBe(true);
    const skipped = backOnA.deliveryResults.find((d) => d.network === 'twitter')!;
    expect(skipped.status).toBe('PUBLISHED');
    expect(skipped.accountId).toBe('tw_A');
    expect(skipped.providerPostId).toBe('tw_a_post');

    await app.close();
  });

  it('R5 publishing [15][2]: the scheduler holds a custom-cover post whose pre-upgrade receipt cannot be verified, and Trash restore does not re-queue one', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: ENC_KEY, PUBLIC_APP_URL: ORIGIN });
    const owner = await registerVerifiedUser(app, 'r5-cover@voution.test');

    const dueIso = new Date(Date.now() - 60_000).toISOString();
    const coverPost = (id: string): PlannerPost => ({
      id,
      blogId: owner.blogId,
      text: 'Custom cover post published before the upgrade',
      firstComment: '',
      scheduledAt: dueIso,
      networks: ['threads'],
      status: 'SCHEDULED',
      media: [
        {
          id: 'vid_r5',
          type: 'VIDEO',
          url: 'https://cdn.example.com/r5.mp4',
          thumbnailUrl: 'https://cdn.example.com/r5-cover.jpg',
          customThumbnail: true
        }
      ],
      notes: ''
    });
    const legacyDigest = await computeLegacyPlannerContentRevision(coverPost('x'));
    const currentDigest = await computePlannerContentRevision(coverPost('x'));
    expect(legacyDigest).not.toBe(currentDigest);
    const legacyReceipt = {
      network: 'threads' as const,
      status: 'PUBLISHED' as const,
      detail: 'Published before upgrade',
      attemptedAt: dueIso,
      contentRevision: legacyDigest,
      providerPostId: 'th_old_post',
      threadPartIds: ['th_old_post'],
      acceptedParts: ['text']
    };

    const seed = (await repo.getUserById(owner.userId))!;
    seed.workspace.brands[0].connections.threads.connected = true;
    seed.workspace.brands[0].connections.threads.accountId = 'th_1';
    seed.workspace.plannerPosts.push({ ...coverPost('pln_r5_sched_cover'), deliveryResults: [legacyReceipt] });
    // Restore case: the only receipt sits on a revision record that is NOT an immutable checkpoint.
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    seed.workspace.deletedPosts = [
      { ...coverPost('pln_r5_trash_cover'), scheduledAt: futureIso, deletedAt: new Date().toISOString() }
    ];
    seed.workspace.plannerPosts.push({
      ...coverPost('pln_r5_trash_cover-rev-abcd1234'),
      scheduledAt: futureIso,
      status: 'FAILED',
      deliveryResults: [legacyReceipt]
    });
    await repo.saveUser(seed);
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'threads',
      accessToken: 'th_tok_1',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'th_1',
      accountHandle: '@th1',
      updatedAt: new Date().toISOString()
    });

    let threadsCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).includes('graph.threads.net')) {
        threadsCalls += 1;
        return new Response(JSON.stringify({ id: 'th_resent', status: 'FINISHED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 200 });
    });

    // [15] Automatic dispatch must not re-send the destination.
    const sched = await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    expect(threadsCalls).toBe(0);
    expect(sched.publishedCount).toBe(0);
    const afterSched = (await repo.getUserById(owner.userId))!;
    const held = afterSched.workspace.plannerPosts.find((p) => p.id === 'pln_r5_sched_cover')!;
    expect(held.status).toBe('DRAFT');
    expect(held.notes).toContain('predates cover-image tracking');
    expect(held.deliveryResults?.[0]).toMatchObject({ contentRevision: legacyDigest, providerPostId: 'th_old_post' });
    expect(afterSched.workspace.notifications[0]?.title).toBe('Scheduled post held for review');

    // [2] Restore: an unverifiable legacy receipt on a plain revision record holds the post as DRAFT.
    const restore = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/deleted/pln_r5_trash_cover/restore',
      headers: browserHeaders(owner.cookie)
    });
    expect(restore.statusCode).toBe(200);
    const restored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === 'pln_r5_trash_cover'
    )!;
    expect(restored.status).toBe('DRAFT');
    expect(restored.notes).toContain('predates cover-image tracking');
    expect(restored.deliveryResults?.some((d) => d.contentRevision === currentDigest) ?? false).toBe(false);

    await app.close();
  });
});
