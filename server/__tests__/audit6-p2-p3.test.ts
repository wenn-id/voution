import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { handleEdgeScheduled } from '../cloudflare/edgeRouter.js';
import { createSubscriptionCheckout } from '../services/billing.js';
import { buildReportPdfBytes } from '../services/reportExport.js';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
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
    '0009_web_event_facts.sql'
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
  return {
    cookie,
    userId: Number(status.json().userId),
    blogId: Number(regBody.primaryBlogId)
  };
}

function wrapStrictD1BudgetDb(inner: D1DatabaseLike) {
  let apiCalls = 0;
  let totalStatements = 0;

  const wrapStmt = (stmt: D1PreparedStatementLike): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(stmt.bind(...values));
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
    _inner: stmt
  } as D1PreparedStatementLike & { _inner: D1PreparedStatementLike });

  const db: D1DatabaseLike = {
    prepare(query: string) {
      return wrapStmt(inner.prepare(query));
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
    getStats: () => ({ apiCalls, totalStatements }),
    reset: () => {
      apiCalls = 0;
      totalStatements = 0;
    }
  };
}

describe('Audit 6 P2 & P3 Findings (#104-#113 / Audit6 #7-#16)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit6 #7 (#104): keeps every multi-owner cron invocation strictly under 50 D1 statements even with 6 due posts across 6 owners (2 unconnected destinations each)', async () => {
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
      const uid = 7000 + i;
      const bid = 9700 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId: bid,
        email: `multi${i}@beeloft.id`,
        name: `Multi Owner ${i}`,
        passwordHash: 'hash',
        apiToken: `tok_multi_${i}`,
        plan: 'STARTER'
      });
      if (i <= 6) {
        ws.plannerPosts.push({
          id: `due-multi-${i}`,
          blogId: bid,
          scheduledAt: pastIso,
          text: `Multi-owner due post ${i}`,
          firstComment: '',
          media: [],
          networks: ['twitter', 'facebook'],
          status: 'SCHEDULED',
          notes: ''
        });
      }
      insertUser.run(uid, `multi${i}@beeloft.id`, `Multi Owner ${i}`, `tok_multi_${i}`, JSON.stringify(ws), nowIso, nowIso);
    }

    const strict = wrapStrictD1BudgetDb(rawDb);
    const repo = new D1PlatformRepository(strict.db);
    await repo.ensureReady();
    expect(strict.getStats().totalStatements).toBeLessThan(50);

    // Run cron ticks until all 6 due posts are processed; EVERY invocation MUST stay strictly < 50 statements!
    for (let tick = 0; tick < 10; tick += 1) {
      strict.reset();
      await handleEdgeScheduled({ DB: strict.db });
      const stats = strict.getStats();
      expect(stats.totalStatements).toBeLessThan(50);
      expect(stats.apiCalls).toBeLessThan(35);

      const remaining = sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM scheduled_posts WHERE status = 'SCHEDULED'")
        .get() as { cnt: number };
      if (remaining.cnt === 0) break;
    }

    const finalRemaining = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM scheduled_posts WHERE status = 'SCHEDULED'")
      .get() as { cnt: number };
    expect(finalRemaining.cnt).toBe(0);
  });

  it('Audit6 #8 (#105): releases final single-use coupon reservation cleanly when Stripe or Midtrans returns a plain-text 502 error', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-coupon@beeloft.id', 'P2 Coupon Owner');

    const meta = await repo.getGlobalMeta();
    meta.coupons.push({
      id: 'cpn-once-502',
      code: 'LASTONE50',
      discountPct: 50,
      planTarget: 'STARTER',
      redemptions: 0,
      maxRedemptions: 1,
      active: true
    });
    await repo.saveGlobalMeta(meta);

    let stripeAttempt = 0;
    const stripeHeaders: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api.stripe.com/v1/checkout/sessions')) {
        stripeAttempt += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        stripeHeaders.push(headers['Idempotency-Key'] ?? null);
        if (stripeAttempt === 1) {
          // Plain-text 502 Bad Gateway that previously crashed res.json() and leaked the coupon!
          return new Response('<html>502 Bad Gateway</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' }
          });
        }
        return new Response(
          JSON.stringify({ id: 'cs_ok_retry', url: 'https://checkout.stripe.com/c/pay/cs_ok_retry' }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    // Attempt 1: 502 plain-text -> MUST return error cleanly AND release coupon reservation
    const failRes = await createSubscriptionCheckout({
      repo,
      env: { STRIPE_SECRET_KEY: 'sk_test_502' },
      user: userRow,
      targetPlan: 'STARTER',
      provider: 'stripe',
      couponCode: 'LASTONE50',
      origin: 'https://beeloftmetric.biz.id'
    });
    expect('error' in failRes).toBe(true);
    expect(stripeHeaders[0]).toBeTruthy();
    expect(await repo.countCouponRedemptions('LASTONE50')).toBe(0);

    // Attempt 2: Retry with the EXACT same single-use coupon MUST now succeed!
    const okRes = await createSubscriptionCheckout({
      repo,
      env: { STRIPE_SECRET_KEY: 'sk_test_502' },
      user: userRow,
      targetPlan: 'STARTER',
      provider: 'stripe',
      couponCode: 'LASTONE50',
      origin: 'https://beeloftmetric.biz.id'
    });
    expect('order' in okRes).toBe(true);
    expect(await repo.countCouponRedemptions('LASTONE50')).toBe(1);

    await app.close();
  });

  it('Audit6 #9 (#106): persists Meta Ads campaign sync continuation cursor so campaign 501 arrives on refresh #2', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-501@beeloft.id', 'P2 501 Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_501_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_501',
      accountName: 'Mega Ad Account',
      updatedAt: new Date().toISOString()
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('act_501?fields=')) {
        return new Response(JSON.stringify({ currency: 'IDR' }), { status: 200 });
      }
      if (url.includes('act_501/insights')) {
        return new Response(
          JSON.stringify({ data: [{ date_start: '2026-12-01', impressions: '1000', clicks: '50', spend: '10000' }] }),
          { status: 200 }
        );
      }
      if (url.includes('act_501/campaigns')) {
        const parsed = new URL(url);
        const pageNum = Number(parsed.searchParams.get('after')?.replace('p', '') || '1');
        if (pageNum <= 10) {
          const start = (pageNum - 1) * 50 + 1;
          const items = Array.from({ length: 50 }, (_, idx) => ({
            id: `c501_${start + idx}`,
            name: `Campaign ${start + idx}`,
            status: 'ACTIVE',
            daily_budget: '100000'
          }));
          const nextPage = pageNum + 1;
          return new Response(
            JSON.stringify({
              data: items,
              paging: {
                cursors: { after: `p${nextPage}` },
                next: `https://graph.facebook.com/v25.0/act_501/campaigns?after=p${nextPage}&access_token=example`
              }
            }),
            { status: 200 }
          );
        }
        // Page 11: campaign #501!
        return new Response(
          JSON.stringify({
            data: [{ id: 'c501_501', name: 'Campaign 501', status: 'ACTIVE', daily_budget: '250000' }]
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const row = (await repo.getUserById(owner.userId))!;
    const brand = row.workspace.brands[0];
    brand.connections.metaAds.connected = true;
    brand.connections.metaAds.verified = true;
    brand.connections.metaAds.accountId = 'act_501';

    // Refresh 1: imports pages 1-10 (500 campaigns) and persists cursor for page 11
    const pass1 = await syncBrandChannelMetrics({ repo, workspace: row.workspace, brand });
    expect(pass1.details.metaAds.toLowerCase()).toContain('more pages remaining');
    expect(row.workspace.adCampaigns.filter((c) => c.platform === 'metaAds')).toHaveLength(500);
    expect(brand.metaAdsSyncCursor?.nextUrl).toContain('after=p11');
    expect(brand.metaAdsSyncCursor?.nextUrl).not.toContain('access_token');
    await repo.saveUser(row);

    // Refresh 2 (after reload!): resumes from persisted cursor and imports campaign #501!
    const reloaded = (await repo.getUserById(owner.userId))!;
    const reloadedBrand = reloaded.workspace.brands[0];
    const pass2 = await syncBrandChannelMetrics({
      repo,
      workspace: reloaded.workspace,
      brand: reloadedBrand
    });
    expect(pass2.details.metaAds.toLowerCase()).not.toContain('more pages remaining');
    expect(reloaded.workspace.adCampaigns.filter((c) => c.platform === 'metaAds')).toHaveLength(501);
    expect(reloaded.workspace.adCampaigns.find((c) => c.externalId === 'c501_501')?.dailyBudget).toBe(250000);
    expect(reloadedBrand.metaAdsSyncCursor).toBeNull();

    await app.close();
  });

  it('Audit6 #10 (#107): surfaces 502 PROVIDER_BUDGET_UNCONFIRMED instead of providerSynced=true when ambiguous read-back omits daily_budget', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-unconf@beeloft.id', 'P2 Unconf Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_unconf_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_unconf_1',
      accountName: 'Unconf Ads',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-camp_unconf`,
      externalId: 'camp_unconf',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'Budget Readback Campaign',
      objective: 'CONVERSIONS',
      status: 'ACTIVE',
      dailyBudget: 100000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: 0,
      currency: 'IDR',
      currencyOffset: 1
    });
    await repo.saveUser(row);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/camp_unconf') && init?.method === 'POST') {
        // Ambiguous 200 without success: true
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.includes('/camp_unconf?fields=')) {
        // Read-back returns status ALONE without daily_budget
        return new Response(JSON.stringify({ id: 'camp_unconf', status: 'ACTIVE' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_unconf`,
      headers: { cookie: owner.cookie },
      payload: { dailyBudget: 99999, confirmDailyBudget: 99999 }
    });
    expect(patchRes.statusCode).toBe(502);
    expect(patchRes.json().code).toBe('PROVIDER_BUDGET_UNCONFIRMED');
    expect(patchRes.json().providerSynced).toBeUndefined();

    const after = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.externalId === 'camp_unconf'
    )!;
    expect(after.dailyBudget).toBe(100000);

    await app.close();
  });

  it('Audit6 #11 (#108): deduplicates retried review task submission via submissionId after lost acknowledgement', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-idemp@beeloft.id', 'P2 Idemp Owner');

    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Idempotent review draft',
        networks: ['instagram'],
        status: 'DRAFT'
      }
    });
    const postId = String(draftRes.json().data.id);

    const taskPayload = {
      blogId: owner.blogId,
      postId,
      submissionId: 'revsub-unique-retry-key-42',
      postText: 'Idempotent review draft',
      network: 'instagram',
      assigneeEmail: 'p2-idemp@beeloft.id',
      assigneeSource: 'roster'
    };

    // Call 1 commits on server (simulating browser lost 503 response after commit)
    const first = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: taskPayload
    });
    expect(first.statusCode).toBe(200);
    const firstTaskId = String(first.json().data.id);

    // Call 2 retries with the same submissionId -> returns the SAME task without creating a duplicate!
    const retry = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: taskPayload
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json().deduplicated).toBe(true);
    expect(retry.json().data.id).toBe(firstTaskId);

    const tasks = (await repo.getUserById(owner.userId))!.workspace.reviewTasks;
    expect(tasks).toHaveLength(1);

    await app.close();
  });

  it('Audit6 #12 (#109): reverts linked post to DRAFT and clears scheduled_posts when reopening an APPROVED task to PENDING', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-reopen@beeloft.id', 'P2 Reopen Owner');

    const futureIso = new Date(Date.now() + 48 * 3600_000).toISOString();
    const postRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Approved then reopened copy',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const postId = String(postRes.json().data.id);

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Approved then reopened copy',
        network: 'twitter',
        assigneeEmail: 'p2-reopen@beeloft.id'
      }
    });
    const taskId = String(taskRes.json().data.id);

    // Approve -> post is SCHEDULED and in scheduled_posts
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
    expect(sqlite.prepare('SELECT status FROM scheduled_posts WHERE post_id = ?').get(postId)).toBeDefined();

    // Transition APPROVED -> PENDING MUST move post back to DRAFT and remove from scheduled_posts!
    const reopenRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PENDING' }
    });
    expect(reopenRes.statusCode).toBe(200);
    expect(reopenRes.json().data.status).toBe('PENDING');

    const postAfter = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === postId
    )!;
    expect(postAfter.status).toBe('DRAFT');
    expect(postAfter.approvedRevision).toBeUndefined();
    expect(sqlite.prepare('SELECT status FROM scheduled_posts WHERE post_id = ?').get(postId)).toBeUndefined();

    await app.close();
  });

  it('Audit6 #13 (#110): enforces bounded retention cleanup deadline even under continuous busy due-post traffic', async () => {
    const { db: rawDb, sqlite } = createSqliteD1Adapter();
    await applyAllMigrations(sqlite);

    const strict = wrapStrictD1BudgetDb(rawDb);
    const repo = new D1PlatformRepository(strict.db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-retain@beeloft.id', 'P2 Retain Owner');

    // Mark maintenance completed + simulate recent prune so tick 1 can defer, then advance deadline / busy ticks
    const oldEventIso = new Date(Date.now() - 95 * 86400_000).toISOString();
    sqlite
      .prepare(
        `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, created_at)
         VALUES ('ev-expired-95d', ?, 'v-old', 's-old', 'pageview', '/old', 'page_view', ?)`
      )
      .run(owner.blogId, oldEventIso);

    // Seed continuous due posts (one for each of 2 consecutive ticks)
    const pastIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.plannerPosts.push(
      {
        id: 'busy-due-1',
        blogId: owner.blogId,
        scheduledAt: pastIso,
        text: 'Busy post 1',
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      },
      {
        id: 'busy-due-2',
        blogId: owner.blogId,
        scheduledAt: pastIso,
        text: 'Busy post 2',
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      }
    );
    await repo.saveUser(row);

    // Run 2 consecutive pruning-enabled cron invocations under continuous due-post traffic
    strict.reset();
    await handleEdgeScheduled({ DB: strict.db });
    expect(strict.getStats().totalStatements).toBeLessThan(50);

    strict.reset();
    await handleEdgeScheduled({ DB: strict.db });
    expect(strict.getStats().totalStatements).toBeLessThan(50);

    // Expired 95-day web event MUST be purged despite continuous busy dispatches!
    const remainingOld = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM web_events WHERE id = 'ev-expired-95d'")
      .get() as { cnt: number };
    expect(remainingOld.cnt).toBe(0);

    await app.close();
  });

  it('Audit6 #14 & #15 (#111, #112): stores and renders full immutable post preview on tasks and rejects non-roster external reviewers', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p2-preview@beeloft.id', 'P2 Preview Owner');

    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const postRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Multi-channel carousel post',
        firstComment: 'Shop link in bio #launch',
        media: [{ id: 'med-1', type: 'IMAGE', url: 'https://cdn.example.com/hero.jpg' }],
        networks: ['instagram', 'facebook'],
        status: 'DRAFT'
      }
    });
    const postId = String(postRes.json().data.id);

    // #15: External email NOT on active brand roster MUST be rejected (even with allowExternalAssignee)
    const externalReject = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Multi-channel carousel post',
        assigneeEmail: 'outsider@no-access.example',
        allowExternalAssignee: true
      }
    });
    expect(externalReject.statusCode).toBe(400);
    expect(externalReject.json().code).toBe('INVALID_BRAND_REVIEWER');

    // #14: Valid roster task stores full immutable snapshot (networks, firstComment, media)
    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId,
        postText: 'Multi-channel carousel post',
        assigneeEmail: 'p2-preview@beeloft.id'
      }
    });
    expect(taskRes.statusCode).toBe(200);
    const createdTask = taskRes.json().data;
    expect(createdTask.networks).toEqual(['instagram', 'facebook']);
    expect(createdTask.firstComment).toBe('Shop link in bio #launch');
    expect(createdTask.media).toHaveLength(1);
    expect(createdTask.media[0].url).toBe('https://cdn.example.com/hero.jpg');

    // Verify TasksView.vue renders all destinations, firstComment, and media preview
    const tasksViewSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/TasksView.vue'),
      'utf8'
    );
    expect(tasksViewSource).toContain('t.networks && t.networks.length ? t.networks : [t.network]');
    expect(tasksViewSource).toContain('v-if="t.firstComment"');
    expect(tasksViewSource).toContain('v-if="t.media && t.media.length > 0"');

    // Verify PlannerView.vue removes the dead-end __custom__ external input and links to /user-management
    const plannerViewSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/views/app/PlannerView.vue'),
      'utf8'
    );
    expect(plannerViewSource).not.toContain('value="__custom__"');
    expect(plannerViewSource).toContain('/user-management');
    expect(plannerViewSource).toContain('submissionId');

    await app.close();
  });

  it('Audit6 #16 (#113): preserves non-ASCII Japanese, CJK, Korean, and accented Latin titles/headers/footers in exported PDFs', () => {
    const pdfBytes = buildReportPdfBytes({
      report: {
        id: 'rep-jp-1',
        blogId: 1,
        title: '東京週報',
        format: 'PDF',
        dateFrom: '2026-11-25',
        dateTo: '2026-12-02',
        createdAt: '2026-12-02T12:00:00.000Z',
        summaryMetrics: {
          impressions: 12000,
          reach: 9500,
          followersDelta: 340,
          postsPublished: 14
        }
      },
      brand: {
        blogId: 1,
        userId: 1,
        name: '渋谷ブランド Café',
        timezone: 'Asia/Tokyo',
        currency: 'JPY',
        isSample: false,
        engagementRatioMode: 'REACH',
        tags: [],
        whiteLabel: {
          enabled: true,
          logoText: '渋谷スタジオ',
          footerNote: '株式会社テスト · 東京',
          primaryColor: '#541d0c'
        },
        aiConfig: { tone: 'formal', language: 'ja', hashtags: true },
        integrations: { lookerStudio: false, adobeExpress: false, googleDrive: false, canva: false },
        connections: {} as never
      }
    });

    const pdfStr = Buffer.from(pdfBytes).toString('latin1');
    expect(pdfStr.startsWith('%PDF-1.4')).toBe(true);
    // MUST NOT replace 東京週報 with four spaces!
    expect(pdfStr).not.toContain('(    ) Tj');
    // UTF-16BE hex for 東京週報: U+6771 U+4EAC U+9031 U+5831
    expect(pdfStr).toContain('<67714EAC90315831> Tj');
    expect(pdfStr).toContain('/ActualText <FEFF67714EAC90315831>');
    expect(pdfStr).toContain('/Title <FEFF67714EAC90315831>');
    // White-label header 渋谷スタジオ (U+6E0B U+8C37 U+30B9 U+30BF U+30B8 U+30AA)
    expect(pdfStr).toContain('<6E0B8C3730B930BF30B830AA> Tj');
    // Embeds Type0 CIDFont + UniJIS-UTF16-H + ToUnicode CMap mapping exact code points
    expect(pdfStr).toContain('/Subtype /Type0');
    expect(pdfStr).toContain('/Encoding /UniJIS-UTF16-H');
    expect(pdfStr).toContain('/ToUnicode');
    expect(pdfStr).toContain('<6771> <6771>');
    expect(pdfStr).toContain('<4EAC> <4EAC>');
    expect(pdfStr).toContain('<9031> <9031>');
    expect(pdfStr).toContain('<5831> <5831>');
    expect(pdfStr).toContain('xref');
    expect(pdfStr).toContain('%%EOF');

    // Accented Latin (WinAnsiEncoding) also preserved without stripping to spaces!
    const latinPdf = Buffer.from(
      buildReportPdfBytes({
        report: {
          id: 'rep-fr-1',
          blogId: 1,
          title: 'Café Résumé €500',
          format: 'PDF',
          dateFrom: '2026-11-25',
          dateTo: '2026-12-02',
          createdAt: '2026-12-02T12:00:00.000Z',
          summaryMetrics: { impressions: 100, reach: 80, followersDelta: 5, postsPublished: 2 }
        }
      })
    ).toString('latin1');
    expect(latinPdf).toContain('/Encoding /WinAnsiEncoding');
    // é = 0xE9 = octal \351, € = 0x80 = octal \200
    expect(latinPdf).toContain('(Caf\\351 R\\351sum\\351 \\200500) Tj');
  });
});
