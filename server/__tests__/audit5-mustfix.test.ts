import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { handleEdgeScheduled } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { processPendingFlowDeliveries } from '../services/socialPublish.js';
import { getMetaCurrencyOffset } from '../services/socialTransport.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createCleanUserWorkspace } from '../workspaceTemplate.js';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

async function applyAllMigrations(sqlite: ReturnType<typeof createSqliteD1Adapter>['sqlite']) {
  for (const file of [
    '0001_production_schema.sql',
    '0002_hardening_sequences_and_ratelimits.sql',
    '0003_concurrency_counters_and_billing.sql',
    '0004_scheduler_webhooks_and_memberships.sql',
    '0005_autolist_schedules.sql',
    '0006_invoices_and_hardening.sql',
    '0007_audit3_hardening.sql',
    '0008_audit4_hardening.sql',
    '0009_web_event_facts.sql',
    '0010_post_inventory.sql',
    '0012_scope_schedules.sql'
  ]) {
    sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
}

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  name: string,
  password = 'Password123!'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name, password }
  });
  expect(res.statusCode).toBe(200);
  const regBody = res.json();
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  const statusBody = status.json();
  return {
    cookie,
    userId: Number(statusBody.userId),
    blogId: Number(regBody.primaryBlogId)
  };
}

/**
 * Strict Cloudflare D1 Free telemetry wrapper:
 * counts API calls, counts EVERY individual SQL statement (including each item inside db.batch),
 * and tracks maximum bound parameters per statement (enforcing D1's 100-parameter limit).
 */
function wrapStrictD1BudgetDb(inner: D1DatabaseLike) {
  let apiCalls = 0;
  let totalStatements = 0;
  let maxBindParams = 0;

  const wrapStmt = (
    stmt: D1PreparedStatementLike,
    bindCount = 0
  ): D1PreparedStatementLike & { _inner: D1PreparedStatementLike; _bindCount: number } => ({
    bind(...values: unknown[]) {
      const nextCount = values.length;
      if (nextCount > maxBindParams) maxBindParams = nextCount;
      return wrapStmt(stmt.bind(...values), nextCount);
    },
    async first<T = Record<string, unknown>>() {
      apiCalls += 1;
      totalStatements += 1;
      return stmt.first<T>();
    },
    async all<T = Record<string, unknown>>() {
      apiCalls += 1;
      totalStatements += 1;
      return stmt.all<T>();
    },
    async run() {
      apiCalls += 1;
      totalStatements += 1;
      return stmt.run();
    },
    _inner: stmt,
    _bindCount: bindCount
  });

  const db: D1DatabaseLike = {
    prepare(query: string) {
      return wrapStmt(inner.prepare(query), 0);
    },
    async batch(statements: D1PreparedStatementLike[]) {
      apiCalls += 1;
      totalStatements += statements.length;
      const unwrapped = statements.map(
        (s) => (s as D1PreparedStatementLike & { _inner?: D1PreparedStatementLike })._inner ?? s
      );
      return inner.batch(unwrapped);
    },
    async exec(query: string) {
      apiCalls += 1;
      totalStatements += 1;
      return inner.exec(query);
    }
  };

  return {
    db,
    getStats: () => ({ apiCalls, totalStatements, maxBindParams }),
    resetInvocationCounts: () => {
      apiCalls = 0;
      totalStatements = 0;
    }
  };
}

describe('Audit 5 Must-Fix Findings (#83-#92 / Audit5 #1-#10)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit5 #1 (#83): uses Meta Marketing API currency offsets (IDR/HUF/TWD=1, BHD/JOD=100) and sends 100,000 IDR as daily_budget 100000', async () => {
    expect(getMetaCurrencyOffset('IDR')).toBe(1);
    expect(getMetaCurrencyOffset('HUF')).toBe(1);
    expect(getMetaCurrencyOffset('TWD')).toBe(1);
    expect(getMetaCurrencyOffset('JPY')).toBe(1);
    expect(getMetaCurrencyOffset('KRW')).toBe(1);
    expect(getMetaCurrencyOffset('VND')).toBe(1);
    expect(getMetaCurrencyOffset('BHD')).toBe(100);
    expect(getMetaCurrencyOffset('JOD')).toBe(100);
    expect(getMetaCurrencyOffset('USD')).toBe(100);

    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'idr-meta@beeloft.id', 'IDR Meta Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_idr_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_idr_100',
      accountName: 'ID Ad Account',
      updatedAt: new Date().toISOString()
    });

    // Seed campaign with stale legacy currencyOffset: 100 on an IDR campaign to prove write ignores stale offset
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].currency = 'IDR';
    row.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-camp_idr_1`,
      externalId: 'camp_idr_1',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'Indonesia Brand Campaign',
      objective: 'OUTCOME_TRAFFIC',
      status: 'ACTIVE',
      dailyBudget: 50000,
      spend: 25000,
      impressions: 5000,
      clicks: 120,
      conversions: 5,
      revenue: 250000,
      currency: 'IDR',
      currencyOffset: 100
    });
    await repo.saveUser(row);

    const sentPayloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/camp_idr_1') && init?.method === 'POST') {
        sentPayloads.push(JSON.parse(String(init.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('act_idr_100?fields=currency')) {
        return new Response(JSON.stringify({ currency: 'IDR' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_idr_1`,
      headers: { cookie: owner.cookie },
      payload: { dailyBudget: 100000, confirmDailyBudget: 100000 }
    });
    expect(patchRes.statusCode).toBe(200);
    expect(sentPayloads).toHaveLength(1);
    // Release check: 100,000 IDR MUST serialize as 100000 (NOT 10000000!)
    expect(sentPayloads[0].daily_budget).toBe(100000);

    const refreshed = (await repo.getUserById(owner.userId))!;
    const saved = refreshed.workspace.adCampaigns.find((c) => c.externalId === 'camp_idr_1')!;
    expect(saved.dailyBudget).toBe(100000);
    expect(saved.currencyOffset).toBe(1);

    await app.close();
  });

  it('Audit5 #2 (#84): isolates reviewers across brands on server and resets selection on brand switch in PlannerView', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'agency-owner@beeloft.id', 'Agency Owner');

    // Create Brand B
    const brandBRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Brand B', timezone: 'Asia/Jakarta' }
    });
    expect(brandBRes.statusCode).toBe(200);
    const brandBId = Number(brandBRes.json().blogId);

    // Assign Reviewer A to Brand A and Reviewer B to Brand B
    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.teamMembers.push(
      {
        id: 'mem-rev-a',
        name: 'Reviewer Brand A',
        email: 'reviewer-a@clienta.id',
        role: 'CLIENT_REVIEWER',
        kind: 'client',
        assignedBrands: [owner.blogId],
        status: 'ACTIVE'
      },
      {
        id: 'mem-rev-b',
        name: 'Reviewer Brand B',
        email: 'reviewer-b@clientb.id',
        role: 'CLIENT_REVIEWER',
        kind: 'client',
        assignedBrands: [brandBId],
        status: 'ACTIVE'
      }
    );
    await repo.saveUser(userRow);

    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const postBRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        scheduledAt: futureIso,
        text: 'Confidential Brand B launch copy',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    expect(postBRes.statusCode).toBe(200);
    const postBId = String(postBRes.json().data.id);

    // 1. Stale Brand A reviewer sent as roster selection for Brand B MUST fail with 400 INVALID_BRAND_REVIEWER
    const staleRosterRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        postId: postBId,
        postText: 'Confidential Brand B launch copy',
        network: 'instagram',
        assigneeEmail: 'reviewer-a@clienta.id',
        assigneeSource: 'roster'
      }
    });
    expect(staleRosterRes.statusCode).toBe(400);
    expect(staleRosterRes.json().code).toBe('INVALID_BRAND_REVIEWER');

    // 2. Stale Brand A reviewer sent without explicit allowExternalAssignee MUST also fail
    const implicitCrossRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        postId: postBId,
        postText: 'Confidential Brand B launch copy',
        network: 'instagram',
        assigneeEmail: 'reviewer-a@clienta.id'
      }
    });
    expect(implicitCrossRes.statusCode).toBe(400);
    expect(implicitCrossRes.json().code).toBe('INVALID_BRAND_REVIEWER');

    // 3. Brand B's own reviewer succeeds and names Reviewer B
    const validRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        postId: postBId,
        postText: 'Confidential Brand B launch copy',
        network: 'instagram',
        assigneeEmail: 'reviewer-b@clientb.id',
        assigneeSource: 'roster'
      }
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.json().data.assigneeEmail).toBe('reviewer-b@clientb.id');
    expect(validRes.json().data.blogId).toBe(brandBId);

    // 4. Verify PlannerView.vue resets reviewer selection on brand switch and submits assigneeSource
    const plannerSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/PlannerView.vue'),
      'utf8'
    );
    expect(plannerSource).toContain("postForm.value.assigneeEmail = ''");
    expect(plannerSource).toContain("postForm.value.customAssigneeEmail = ''");
    expect(plannerSource).toContain("assigneeSource: 'roster'");
    expect(plannerSource).toContain('/user-management');

    await app.close();
  });

  it('Audit5 #3 (#85): preserves concurrent draft edits during both cron and manual publication while attaching receipt to dispatched revision', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'publish-race@beeloft.id', 'Publish Race Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_race_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-race-1',
      accountName: '@race',
      updatedAt: new Date().toISOString()
    });

    const pastIso = new Date(Date.now() - 5 * 60_000).toISOString();
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].connections.twitter.connected = true;
    row.workspace.brands[0].connections.twitter.verified = true;
    row.workspace.brands[0].connections.twitter.accountId = 'tw-race-1';
    row.workspace.plannerPosts.push(
      {
        id: 'post-cron-race',
        blogId: owner.blogId,
        scheduledAt: pastIso,
        text: 'Original cron caption',
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      },
      {
        id: 'post-manual-race',
        blogId: owner.blogId,
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        text: 'Original manual caption',
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'DRAFT',
        notes: ''
      }
    );
    await repo.saveUser(row);

    // Part A: Cron publication interrupted by concurrent edit
    let releaseCronFetch!: () => void;
    let cronFetchStarted!: () => void;
    const cronFetchGate = new Promise<void>((resolve) => {
      releaseCronFetch = resolve;
    });
    const cronFetchReady = new Promise<void>((resolve) => {
      cronFetchStarted = resolve;
    });

    let releaseManualFetch!: () => void;
    let manualFetchStarted!: () => void;
    const manualFetchGate = new Promise<void>((resolve) => {
      releaseManualFetch = resolve;
    });
    const manualFetchReady = new Promise<void>((resolve) => {
      manualFetchStarted = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api.twitter.com/2/tweets')) {
        const payload = JSON.parse(String(init?.body || '{}')) as { text?: string };
        if (payload.text === 'Original cron caption') {
          cronFetchStarted();
          await cronFetchGate;
          return new Response(JSON.stringify({ data: { id: 'tw_cron_receipt_1' } }), { status: 201 });
        }
        if (payload.text === 'Original manual caption') {
          manualFetchStarted();
          await manualFetchGate;
          return new Response(JSON.stringify({ data: { id: 'tw_manual_receipt_2' } }), { status: 201 });
        }
      }
      return new Response('{}', { status: 404 });
    });

    const cronPromise = runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    await cronFetchReady;

    // Editor modifies the post while provider response is in flight
    const concurrentCronEdit = await app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/post-cron-race',
      headers: { cookie: owner.cookie },
      payload: { text: 'Concurrent edited cron caption', status: 'DRAFT' }
    });
    expect(concurrentCronEdit.statusCode).toBe(200);
    expect(concurrentCronEdit.json().data.status).toBe('DRAFT');

    releaseCronFetch();
    const cronSummary = await cronPromise;
    expect(cronSummary.publishedCount).toBe(1);

    const afterCron = (await repo.getUserById(owner.userId))!;
    const liveCronPost = afterCron.workspace.plannerPosts.find((p) => p.id === 'post-cron-race')!;
    expect(liveCronPost.text).toBe('Concurrent edited cron caption');
    expect(liveCronPost.status).toBe('DRAFT');

    const cronReceiptPost = afterCron.workspace.plannerPosts.find(
      (p) => p.id.startsWith('post-cron-race-rev-') && p.status === 'PUBLISHED'
    );
    expect(cronReceiptPost).toBeDefined();
    expect(cronReceiptPost!.text).toBe('Original cron caption');
    expect(cronReceiptPost!.deliveryResults?.[0]?.providerPostId).toBe('tw_cron_receipt_1');
    expect(afterCron.workspace.topPosts.some((tp) => tp.title.includes('Original cron caption'))).toBe(true);
    expect(afterCron.workspace.topPosts.some((tp) => tp.title.includes('Concurrent edited cron caption'))).toBe(false);

    // Part B: Manual publication interrupted by concurrent edit
    const manualPromise = app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/post-manual-race',
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    await manualFetchReady;

    const concurrentManualEdit = await app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/post-manual-race',
      headers: { cookie: owner.cookie },
      payload: { text: 'Concurrent edited manual caption', status: 'DRAFT' }
    });
    expect(concurrentManualEdit.statusCode).toBe(200);

    releaseManualFetch();
    const manualRes = await manualPromise;
    expect(manualRes.statusCode).toBe(200);

    const afterManual = (await repo.getUserById(owner.userId))!;
    const liveManualPost = afterManual.workspace.plannerPosts.find((p) => p.id === 'post-manual-race')!;
    expect(liveManualPost.text).toBe('Concurrent edited manual caption');
    expect(liveManualPost.status).toBe('DRAFT');

    const manualReceiptPost = afterManual.workspace.plannerPosts.find(
      (p) => p.id.startsWith('post-manual-race-rev-') && p.status === 'PUBLISHED'
    );
    expect(manualReceiptPost).toBeDefined();
    expect(manualReceiptPost!.text).toBe('Original manual caption');
    expect(manualReceiptPost!.deliveryResults?.[0]?.providerPostId).toBe('tw_manual_receipt_2');

    await app.close();
  });

  it('Audit5 #4 (#86): invalidates approval even on explicit status=SCHEDULED edits and rejects legacy revision-less approvals when content differs', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'approval-prec@beeloft.id', 'Approval Prec Owner');
    const futureIso = new Date(Date.now() + 48 * 3600_000).toISOString();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Reviewed v1 copy',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const postId = String(createRes.json().data.id);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Reviewed v1 copy',
        network: 'twitter',
        assigneeEmail: 'approval-prec@beeloft.id'
      }
    });
    const taskId = String(taskRes.json().data.id);

    // Approve -> post becomes SCHEDULED
    const approveRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approveRes.statusCode).toBe(200);

    // Edit text while explicitly passing status: 'SCHEDULED' -> MUST revert to DRAFT and invalidate approval!
    const editRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Unreviewed v2 copy', status: 'SCHEDULED' }
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().data.status).toBe('DRAFT');

    const schedRow = sqlite
      .prepare('SELECT status FROM scheduled_posts WHERE post_id = ?')
      .get(postId) as { status: string } | undefined;
    expect(schedRow).toBeUndefined();

    // Legacy task without contentRevision whose text differs from current post MUST fail closed with 409
    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.reviewTasks.unshift({
      id: 'tsk-legacy-no-rev',
      blogId: owner.blogId,
      postId,
      postText: 'Old legacy caption before edit',
      network: 'twitter',
      assigneeName: 'Approval Prec Owner',
      assigneeEmail: 'approval-prec@beeloft.id',
      status: 'PENDING',
      createdAt: new Date().toISOString()
    });
    await repo.saveUser(userRow);

    const legacyApprove = await app.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk-legacy-no-rev',
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(legacyApprove.statusCode).toBe(409);
    expect(legacyApprove.json().code).toBe('STALE_REVIEW_REVISION');

    await app.close();
  });

  it('Audit5 #5 (#87): persists rejection against trashed posts, blocks approval in trash, and restores rejected posts as DRAFT', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'trash-verdict@beeloft.id', 'Trash Verdict Owner');
    const futureIso = new Date(Date.now() + 72 * 3600_000).toISOString();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Post to trash and reject',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    const postId = String(createRes.json().data.id);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Post to trash and reject',
        network: 'instagram',
        assigneeEmail: 'trash-verdict@beeloft.id'
      }
    });
    const taskId = String(taskRes.json().data.id);

    // 1. Approve -> SCHEDULED
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${taskId}`,
          headers: { cookie: owner.cookie },
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);

    // 2. Move to trash
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v2/planner/posts/${postId}`,
          headers: { cookie: owner.cookie }
        })
      ).statusCode
    ).toBe(200);

    // 3. Attempting to approve while in trash MUST fail with 409 POST_IN_TRASH
    const approveInTrash = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approveInTrash.statusCode).toBe(409);
    expect(approveInTrash.json().code).toBe('POST_IN_TRASH');

    // 4. Reject while in trash -> 200 and updates archived post + task
    const rejectInTrash = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'REJECTED' }
    });
    expect(rejectInTrash.statusCode).toBe(200);
    expect(rejectInTrash.json().data.status).toBe('REJECTED');

    // 5. Restore -> MUST restore as DRAFT (NOT SCHEDULED, NOT in scheduled_posts)
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${postId}/restore`,
      headers: { cookie: owner.cookie }
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().data.status).toBe('DRAFT');

    const schedRow = sqlite
      .prepare('SELECT status FROM scheduled_posts WHERE post_id = ?')
      .get(postId) as { status: string } | undefined;
    expect(schedRow).toBeUndefined();

    await app.close();
  });

  it('Audit5 #6 (#88): merges only confirmed fields on concurrent Meta Ads pause + budget updates without clobbering either change', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'ads-conc@beeloft.id', 'Ads Conc Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_conc_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_conc_1',
      accountName: 'Conc Ads',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].currency = 'IDR';
    row.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-camp_conc_1`,
      externalId: 'camp_conc_1',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'Concurrent Campaign',
      objective: 'CONVERSIONS',
      status: 'ACTIVE',
      dailyBudget: 100000,
      spend: 50000,
      impressions: 1000,
      clicks: 50,
      conversions: 2,
      revenue: 200000,
      currency: 'IDR',
      currencyOffset: 1
    });
    await repo.saveUser(row);

    let pauseStarted!: () => void;
    let releasePause!: () => void;
    const pauseReady = new Promise<void>((r) => {
      pauseStarted = r;
    });
    const pauseGate = new Promise<void>((r) => {
      releasePause = r;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/camp_conc_1') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as {
          status?: string;
          daily_budget?: number;
        };
        if (body.status === 'PAUSED') {
          pauseStarted();
          await pauseGate;
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. Start pause request and hold its acknowledgement
    const pausePromise = app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_conc_1`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    await pauseReady;

    // 2. While pause is in flight, update budget 100,000 -> 120,000
    const budgetRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_conc_1`,
      headers: { cookie: owner.cookie },
      payload: { dailyBudget: 120000, confirmDailyBudget: 120000 }
    });
    expect(budgetRes.statusCode).toBe(200);

    // 3. Release pause acknowledgement
    releasePause();
    const pauseRes = await pausePromise;
    expect(pauseRes.statusCode).toBe(200);

    // Both acknowledged changes MUST survive!
    const finalCamp = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.externalId === 'camp_conc_1'
    )!;
    expect(finalCamp.status).toBe('PAUSED');
    expect(finalCamp.dailyBudget).toBe(120000);

    await app.close();
  });

  it('Audit5 #7 (#89): keeps cold init + first read + every cron tick strictly below D1 50-statement and 100-bind-parameter limits across 26 dirty workspaces and 120 legacy roster emails', async () => {
    // Part A: 26 legacy workspaces where EVERY workspace has a dirty historical attribution URL + due post in #26
    const { db: rawDb, sqlite } = createSqliteD1Adapter();
    await applyAllMigrations(sqlite);

    const pastIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const nowIso = new Date().toISOString();
    const insertUser = sqlite.prepare(
      `INSERT INTO users (
         user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
         plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'hash', 'salt', ?, NULL, 0, 'STARTER', 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
    );

    for (let i = 1; i <= 26; i += 1) {
      const uid = 4000 + i;
      const blogId = 9400 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId,
        email: `dirty${i}@beeloft.id`,
        name: `Dirty User ${i}`,
        passwordHash: 'hash',
        apiToken: `tok_dirty_${i}`,
        plan: 'STARTER'
      });
      // Every single workspace has a historical attribution URL needing redaction
      ws.attributionEvents.push({
        id: `att-dirty-${i}`,
        visitorId: `v-${i}`,
        sessionId: `s-${i}`,
        type: 'pageview',
        path: `/pricing?utm_campaign=legacy_${i}&secret=abc`,
        eventName: 'page_view',
        utmSource: 'ads',
        utmMedium: 'cpc',
        referral: `https://partner.example/ref?token=xyz_${i}`,
        timestamp: nowIso
      });
      if (i === 26) {
        ws.brands[0].connections.twitter.connected = true;
        ws.brands[0].connections.twitter.verified = true;
        ws.brands[0].connections.twitter.accountId = 'tw-dirty-26';
        ws.plannerPosts.push({
          id: 'post-dirty-26',
          blogId,
          scheduledAt: pastIso,
          text: 'Due post in dirty workspace #26',
          firstComment: '',
          media: [],
          networks: ['twitter'],
          status: 'SCHEDULED',
          notes: ''
        });
      }
      insertUser.run(
        uid,
        `dirty${i}@beeloft.id`,
        `Dirty User ${i}`,
        `tok_dirty_${i}`,
        JSON.stringify(ws),
        nowIso,
        nowIso
      );
    }

    sqlite
      .prepare(
        `INSERT INTO oauth_credentials (blog_id, user_id, network, access_token, refresh_token, expires_at, account_id, account_handle, updated_at)
         VALUES (9426, 4026, 'twitter', 'tw_dirty_tok', NULL, NULL, 'tw-dirty-26', '@dirty26', ?)`
      )
      .run(nowIso);

    const publishedTexts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('api.twitter.com/2/tweets')) {
        const body = JSON.parse(String(init?.body || '{}')) as { text?: string };
        publishedTexts.push(body.text || '');
        return new Response(JSON.stringify({ data: { id: 'tw_dirty_sent_26' } }), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    });

    const strict = wrapStrictD1BudgetDb(rawDb);
    const repo = new D1PlatformRepository(strict.db);

    // Cold init + first account read MUST stay strictly under 50 SQL statements (even counting every batch statement!)
    await repo.ensureReady();
    const firstAccount = await repo.getUserById(4001, { chunks: 'none' });
    expect(firstAccount).not.toBeNull();
    const initPlusReadStats = strict.getStats();
    expect(initPlusReadStats.totalStatements).toBeLessThan(50);
    expect(initPlusReadStats.apiCalls).toBeLessThan(30);
    expect(initPlusReadStats.maxBindParams).toBeLessThanOrEqual(100);

    // Every single cron tick MUST stay strictly under 50 SQL statements until migration completes
    let completed = false;
    for (let tick = 0; tick < 10 && !completed; tick += 1) {
      strict.resetInvocationCounts();
      await handleEdgeScheduled({ DB: strict.db });
      const tickStats = strict.getStats();
      expect(tickStats.totalStatements).toBeLessThan(50);
      expect(tickStats.maxBindParams).toBeLessThanOrEqual(100);

      const cpRow = sqlite
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'index_backfill_v4'")
        .get() as { value_json: string };
      completed = Boolean(JSON.parse(cpRow.value_json).completed);
    }

    expect(completed).toBe(true);
    expect(publishedTexts).toEqual(['Due post in dirty workspace #26']);

    // Verify all 26 workspaces had their query strings redacted
    const dirtyRemaining = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE workspace_json LIKE '%secret=abc%'")
      .get() as { cnt: number };
    expect(dirtyRemaining.cnt).toBe(0);

    // Part B: Legacy roster with 12 unresolved addresses across 10 workspaces (= 120 distinct emails)
    const { db: rosterRawDb, sqlite: rosterSqlite } = createSqliteD1Adapter();
    await applyAllMigrations(rosterSqlite);
    const insertRosterUser = rosterSqlite.prepare(
      `INSERT INTO users (
         user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
         plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'hash', 'salt', ?, NULL, 0, 'STARTER', 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
    );

    // Add 1 real collaborator user whose email appears in workspace #10
    const realCollabWs = createCleanUserWorkspace({
      userId: 5999,
      blogId: 9999,
      email: 'resolved-collab@agency.id',
      name: 'Resolved Collab',
      passwordHash: 'hash',
      apiToken: 'tok_resolved_collab',
      plan: 'FREE'
    });
    insertRosterUser.run(
      5999,
      'resolved-collab@agency.id',
      'Resolved Collab',
      'tok_resolved_collab',
      JSON.stringify(realCollabWs),
      nowIso,
      nowIso
    );

    for (let i = 1; i <= 10; i += 1) {
      const uid = 5000 + i;
      const bid = 9500 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId: bid,
        email: `roster-owner-${i}@beeloft.id`,
        name: `Roster Owner ${i}`,
        passwordHash: 'hash',
        apiToken: `tok_roster_${i}`,
        plan: 'STARTER'
      });
      for (let j = 1; j <= 12; j += 1) {
        ws.teamMembers.push({
          id: `legacy-m-${i}-${j}`,
          name: `Legacy Member ${i}-${j}`,
          email: i === 10 && j === 12 ? 'resolved-collab@agency.id' : `legacy-${i}-${j}@external.invalid`,
          role: 'EDITOR',
          kind: 'team',
          assignedBrands: [bid],
          status: 'ACTIVE'
        });
      }
      insertRosterUser.run(
        uid,
        `roster-owner-${i}@beeloft.id`,
        `Roster Owner ${i}`,
        `tok_roster_${i}`,
        JSON.stringify(ws),
        nowIso,
        nowIso
      );
    }

    const rosterStrict = wrapStrictD1BudgetDb(rosterRawDb);
    const rosterRepo = new D1PlatformRepository(rosterStrict.db);
    await rosterRepo.ensureReady();
    await handleEdgeScheduled({ DB: rosterStrict.db });

    // MUST NEVER exceed Cloudflare D1's 100 bound parameters per statement!
    expect(rosterStrict.getStats().maxBindParams).toBeLessThanOrEqual(80);
    expect(rosterStrict.getStats().totalStatements).toBeLessThan(50);

    const grants = await rosterRepo.listBrandMembershipsForUser(5999);
    expect(grants.some((g) => g.blogId === 9510)).toBe(true);
  });

  it('Audit5 #8 (#90): marks outbound DM AMBIGUOUS on generic post-dispatch connection loss and never retries blindly', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'dm-loss@beeloft.id', 'DM Loss Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_loss_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_loss_page',
      accountName: '@lossbrand',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.flows.push({
      id: 'flw-loss-1',
      blogId: owner.blogId,
      name: 'Loss Flow',
      network: 'instagram',
      commentTrigger: 'all',
      keywords: [],
      dmText: 'Here is your link!',
      buttonUrl: 'https://beeloftmetric.biz.id',
      status: 'ACTIVE',
      executionsCount: 0,
      executions: []
    });
    row.workspace.inboxThreads.push({
      id: 'thr-loss-1',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      contactName: 'Buyer',
      contactHandle: '@buyer',
      externalSenderId: 'ig_sender_777',
      status: 'UNREAD',
      updatedAt: new Date().toISOString(),
      messages: []
    });
    await repo.saveUser(row);

    const nowIso = new Date().toISOString();
    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: 'dm-loss-unique-delivery-key-1',
        userId: owner.userId,
        blogId: owner.blogId,
        flowId: 'flw-loss-1',
        threadId: 'thr-loss-1',
        network: 'instagram',
        senderId: 'ig_sender_777',
        commentId: null,
        contactHandle: '@buyer',
        triggerText: 'need link',
        dmPayload: 'Here is your link!',
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: nowIso,
        claimedAt: null,
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    let fetchCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCalls += 1;
      // Provider received the request, then the socket dropped before returning HTTP response
      throw new TypeError('fetch failed');
    });

    const pass1 = await processPendingFlowDeliveries({ repo, onlyUserId: owner.userId });
    expect(fetchCalls).toBe(1);
    expect(pass1.ambiguous).toBe(1);
    expect(pass1.delivered).toBe(0);

    const statusRow = sqlite
      .prepare("SELECT status FROM pending_flow_deliveries WHERE delivery_key = 'dm-loss-unique-delivery-key-1'")
      .get() as { status: string };
    expect(statusRow.status).toBe('AMBIGUOUS');

    // Subsequent scheduler pass MUST NOT send a second duplicate DM!
    const pass2 = await processPendingFlowDeliveries({ repo, onlyUserId: owner.userId });
    expect(fetchCalls).toBe(1);
    expect(pass2.delivered).toBe(0);

    await app.close();
  });

  it('Audit5 #9 (#91): preserves distinct DM receipts sharing the same 48+ character deliveryKey prefix', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'dm-prefix@beeloft.id', 'DM Prefix Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_pref_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_pref_page',
      accountName: '@prefbrand',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.flows.push({
      id: 'flw-pref-1',
      blogId: owner.blogId,
      name: 'Prefix Flow',
      network: 'instagram',
      commentTrigger: 'all',
      keywords: [],
      dmText: 'Reply body',
      buttonUrl: '',
      status: 'ACTIVE',
      executionsCount: 0,
      executions: []
    });
    row.workspace.inboxThreads.push({
      id: 'thr-pref-1',
      blogId: owner.blogId,
      network: 'instagram',
      channelType: 'COMMENT',
      contactName: 'Lead',
      contactHandle: '@lead',
      externalSenderId: 'ig_lead_88',
      status: 'UNREAD',
      updatedAt: new Date().toISOString(),
      messages: []
    });
    await repo.saveUser(row);

    const sharedPrefix = 'instagram:very-long-webhook-event-identifier-prefix-0123456789:';
    expect(sharedPrefix.length).toBeGreaterThan(55);
    const key1 = `${sharedPrefix}event_alpha`;
    const key2 = `${sharedPrefix}event_beta`;
    const nowIso = new Date().toISOString();

    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: key1,
        userId: owner.userId,
        blogId: owner.blogId,
        flowId: 'flw-pref-1',
        threadId: 'thr-pref-1',
        network: 'instagram',
        senderId: 'ig_lead_88',
        commentId: null,
        contactHandle: '@lead',
        triggerText: 'hi 1',
        dmPayload: 'Reply one',
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: nowIso,
        claimedAt: null,
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso
      },
      {
        deliveryKey: key2,
        userId: owner.userId,
        blogId: owner.blogId,
        flowId: 'flw-pref-1',
        threadId: 'thr-pref-1',
        network: 'instagram',
        senderId: 'ig_lead_88',
        commentId: null,
        contactHandle: '@lead',
        triggerText: 'hi 2',
        dmPayload: 'Reply two',
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: nowIso,
        claimedAt: null,
        lastError: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    let seq = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      seq += 1;
      return new Response(JSON.stringify({ message_id: `ig_dm_receipt_${seq}` }), { status: 200 });
    });

    const summary = await processPendingFlowDeliveries({ repo, onlyUserId: owner.userId });
    expect(summary.delivered).toBe(2);

    const after = (await repo.getUserById(owner.userId))!;
    const thr = after.workspace.inboxThreads.find((t) => t.id === 'thr-pref-1')!;
    expect(thr.messages).toHaveLength(2);
    expect(new Set(thr.messages.map((m) => m.id)).size).toBe(2);
    expect(thr.messages.map((m) => m.externalMessageId).sort()).toEqual([
      'ig_dm_receipt_1',
      'ig_dm_receipt_2'
    ]);
    const flowAfter = after.workspace.flows.find((f) => f.id === 'flw-pref-1')!;
    expect(flowAfter.executions).toHaveLength(2);
    expect(new Set(flowAfter.executions.map((e) => e.id)).size).toBe(2);

    await app.close();
  });

  it('Audit5 #10 (#92): rejects cross-brand post links on task creation and blocks cross-brand moderation on task decisions', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'brand-scope@beeloft.id', 'Brand Scope Owner');

    const brandBRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Brand B Scope', timezone: 'UTC' }
    });
    const brandBId = Number(brandBRes.json().blogId);

    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const postARes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Brand A Scheduled Post',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    const postAId = String(postARes.json().data.id);

    // 1. Creation MUST reject Brand A's postId when creating a task on Brand B
    const badCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        postId: postAId,
        postText: 'Brand A Scheduled Post',
        network: 'twitter',
        assigneeEmail: 'brand-scope@beeloft.id'
      }
    });
    expect(badCreate.statusCode).toBe(404);
    expect(badCreate.json().code).toBe('POST_NOT_FOUND_IN_BRAND');

    // 2. Omitting postId creates an explicit standalone task
    const standaloneRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brandBId,
        postText: 'Standalone editorial review checklist',
        network: 'instagram',
        assigneeEmail: 'brand-scope@beeloft.id'
      }
    });
    expect(standaloneRes.statusCode).toBe(200);
    expect(standaloneRes.json().data.standalone).toBe(true);
    expect(standaloneRes.json().data.postId).toBe('');

    // 3. Even if a legacy mismatched task exists in storage, deciding it MUST NOT touch Brand A's post
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.reviewTasks.unshift({
      id: 'tsk-cross-brand-legacy',
      blogId: brandBId,
      postId: postAId,
      postText: 'Brand A Scheduled Post',
      network: 'twitter',
      assigneeName: 'Brand Scope Owner',
      assigneeEmail: 'brand-scope@beeloft.id',
      status: 'PENDING',
      createdAt: new Date().toISOString()
    });
    await repo.saveUser(row);

    const decisionRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk-cross-brand-legacy',
      headers: { cookie: owner.cookie },
      payload: { status: 'REJECTED' }
    });
    expect(decisionRes.statusCode).toBe(200);

    const postAAfter = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === postAId
    )!;
    expect(postAAfter.status).toBe('SCHEDULED');

    await app.close();
  });
});
