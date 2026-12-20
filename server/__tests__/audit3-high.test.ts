import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { encryptAtRest, hmacSha256Hex, sha256Hex } from '../security/crypto.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { utcIsoToZonedLocal } from '../services/timezone.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createCleanUserWorkspace } from '../workspaceTemplate.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { lastInviteToken } from './inviteTokenHelper.js';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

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

describe('Audit 3 High Findings (#48-#57 / Audit #1-#10)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit3 Migrations: executes 0001..0007 idempotently twice on real SQLite D1', async () => {
    const { sqlite } = createSqliteD1Adapter();
    const files = [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql',
      '0007_audit3_hardening.sql'
    ];
    for (const file of files) {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      sqlite.exec(sql);
      sqlite.exec(sql);
    }
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));
    expect(names.has('pending_token_invalidations')).toBe(true);
    expect(names.has('pending_flow_deliveries')).toBe(true);
    expect(names.has('user_collection_chunks')).toBe(true);
  });

  it('Audit3 #1 (#48): deleting a brand holds due scheduled posts in DRAFT, stops provider calls, and keeps them DRAFT on restore', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      ADMIN_BOOTSTRAP_TOKEN: 'audit3-admin-bootstrap-token-32-chars!'
    });

    const owner = await registerUser(app, 'delbrand-owner@beeloft.id', 'Brand Owner');
    // Promote owner to ADMIN so we can test restore-brand endpoint as well
    const ownerRow = (await repo.getUserById(owner.userId))!;
    ownerRow.role = 'ADMIN';
    ownerRow.plan = 'UNLIMITED';
    ownerRow.workspace.user.maxBrands = 50;
    await repo.saveUser(ownerRow);

    // Create a second brand so we can delete it cleanly
    const addBrandRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Doomed Brand', timezone: 'UTC' }
    });
    expect(addBrandRes.statusCode).toBe(200);
    const doomedBlogId = Number(addBrandRes.json().blogId);

    // Connect Twitter write token on the doomed brand
    await repo.saveOAuthCredential({
      blogId: doomedBlogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_doomed_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-doomed',
      accountName: '@doomed',
      updatedAt: new Date().toISOString()
    });
    const freshOwner = (await repo.getUserById(owner.userId))!;
    const doomedBrand = freshOwner.workspace.brands.find((b) => b.blogId === doomedBlogId)!;
    doomedBrand.connections.twitter = {
      network: 'twitter',
      connected: true,
      accountName: '@doomed',
      accountId: 'tw-doomed',
      lastSync: new Date().toISOString(),
      verified: true,
      authMode: 'oauth2'
    };
    const pastIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    freshOwner.workspace.plannerPosts.push({
      id: 'pln-doomed-due',
      blogId: doomedBlogId,
      scheduledAt: pastIso,
      text: 'Must never publish after brand delete',
      firstComment: '',
      media: [],
      networks: ['twitter'],
      status: 'SCHEDULED',
      notes: ''
    });
    freshOwner.workspace.autolists.push({
      id: 'al-doomed',
      blogId: doomedBlogId,
      name: 'Doomed AutoList',
      active: true,
      networks: ['twitter'],
      scheduleRule: 'DAILY',
      postsCount: 1,
      entries: [{ id: 'e1', text: 'Auto evergreen post' }],
      cursor: 0,
      nextRunAt: pastIso,
      lastRunAt: null
    });
    await repo.saveUser(freshOwner);

    const providerCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      providerCalls.push(String(input));
      return new Response(JSON.stringify({ data: { id: 'tw-should-not-send' } }), { status: 201 });
    });

    // Delete the brand
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/admin/delete-profile?blogId=${doomedBlogId}`,
      headers: { cookie: owner.cookie }
    });
    expect(delRes.statusCode).toBe(200);

    // Verify scheduled_posts and autolist_schedules rows are gone
    const schedCount = sqlite
      .prepare('SELECT COUNT(*) as c FROM scheduled_posts WHERE blog_id = ?')
      .get(doomedBlogId) as { c: number };
    const alCount = sqlite
      .prepare('SELECT COUNT(*) as c FROM autolist_schedules WHERE blog_id = ?')
      .get(doomedBlogId) as { c: number };
    expect(schedCount.c).toBe(0);
    expect(alCount.c).toBe(0);

    // Even if a stale scheduled_posts index row existed, scheduler guard MUST NOT dispatch
    sqlite
      .prepare(
        `INSERT INTO scheduled_posts (post_id, user_id, blog_id, scheduled_at, status, updated_at)
         VALUES (?, ?, ?, ?, 'SCHEDULED', ?)`
      )
      .run('pln-doomed-due', owner.userId, doomedBlogId, pastIso, new Date().toISOString());

    const runResult = await runScheduledJobs(repo);
    expect(providerCalls).toHaveLength(0);
    expect(runResult.publishedCount).toBe(0);

    // Verify post is held in DRAFT
    const afterDelete = (await repo.getUserById(owner.userId))!;
    const postAfterDelete = afterDelete.workspace.plannerPosts.find((p) => p.id === 'pln-doomed-due')!;
    expect(postAfterDelete.status).toBe('DRAFT');
    expect(postAfterDelete.heldByBrandDelete).toBe(true);

    // Restore brand: post stays DRAFT (explicit re-schedule required), scheduler still sends 0
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/backoffice/restore-brand/${doomedBlogId}`,
      headers: { cookie: owner.cookie }
    });
    expect(restoreRes.statusCode).toBe(200);

    await runScheduledJobs(repo);
    expect(providerCalls).toHaveLength(0);
    const afterRestore = (await repo.getUserById(owner.userId))!;
    const postAfterRestore = afterRestore.workspace.plannerPosts.find((p) => p.id === 'pln-doomed-due')!;
    expect(postAfterRestore.status).toBe('DRAFT');

    await app.close();
  });

  it('Audit3 #2 (#49): pausing imported Meta campaign calls Meta Graph API first, fails closed on provider error, and blocks non-Meta imported edits', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'ads-owner@beeloft.id', 'Ads Owner');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_ads_write_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_123456',
      accountName: 'Meta Ad Account',
      updatedAt: new Date().toISOString()
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.adCampaigns.push(
      {
        id: 'meta-998877',
        externalId: '998877',
        source: 'imported',
        providerManageUrl: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns',
        blogId: owner.blogId,
        platform: 'metaAds',
        name: 'Spring Meta Sale',
        objective: 'CONVERSIONS',
        status: 'ACTIVE',
        dailyBudget: 50,
        spend: 120,
        impressions: 5000,
        clicks: 240,
        conversions: 18,
        revenue: 640
      },
      {
        id: 'google-554433',
        externalId: '554433',
        source: 'imported',
        blogId: owner.blogId,
        platform: 'googleAds',
        name: 'Search Brand Terms',
        objective: 'SEARCH',
        status: 'ACTIVE',
        dailyBudget: 40,
        spend: 90,
        impressions: 3000,
        clicks: 150,
        conversions: 10,
        revenue: 400
      }
    );
    await repo.saveUser(userRow);

    const metaRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let failMeta = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      metaRequests.push({ url, body });
      if (failMeta) {
        return new Response(JSON.stringify({ error: { message: 'Temporary Meta error' } }), {
          status: 500
        });
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    // 1. Provider failure MUST leave local status ACTIVE
    const failPause = await app.inject({
      method: 'PATCH',
      url: '/api/v2/advertising/campaigns/meta-998877',
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    expect(failPause.statusCode).toBe(502);
    expect(metaRequests).toHaveLength(1);
    expect(metaRequests[0].url).toContain('graph.facebook.com/v25.0/998877');
    expect(metaRequests[0].body.status).toBe('PAUSED');
    const stillActive = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.id === 'meta-998877'
    )!;
    expect(stillActive.status).toBe('ACTIVE');

    // 2. Provider confirmation updates local status to PAUSED
    failMeta = false;
    const okPause = await app.inject({
      method: 'PATCH',
      url: '/api/v2/advertising/campaigns/meta-998877',
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    expect(okPause.statusCode).toBe(200);
    expect(okPause.json().providerSynced).toBe(true);
    const nowPaused = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.id === 'meta-998877'
    )!;
    expect(nowPaused.status).toBe('PAUSED');

    // 3. Imported Google Ads campaign is explicitly read-only with providerManageUrl
    const googlePause = await app.inject({
      method: 'PATCH',
      url: '/api/v2/advertising/campaigns/google-554433',
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    expect(googlePause.statusCode).toBe(409);
    expect(googlePause.json().code).toBe('REMOTE_CAMPAIGN_READ_ONLY');
    expect(googlePause.json().providerManageUrl).toContain('ads.google.com');

    await app.close();
  });

  it('Audit3 #3 (#50): interrupted retry preserves confirmed PUBLISHED receipt regardless of destination ordering', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'retry-order@beeloft.id', 'Retry Order');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_ok_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-1',
      accountName: '@ok',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'fb_page_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'page_1',
      accountName: 'FB Page',
      updatedAt: new Date().toISOString()
    });

    let facebookFails = true;
    let twitterCalls = 0;
    let facebookCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('api.x.com') || url.includes('api.twitter.com')) {
        twitterCalls += 1;
        return new Response(JSON.stringify({ data: { id: `tw-${twitterCalls}` } }), { status: 201 });
      }
      if (url.includes('graph.facebook.com')) {
        facebookCalls += 1;
        if (facebookFails) {
          return new Response(JSON.stringify({ error: { message: 'FB down' } }), { status: 500 });
        }
        return new Response(JSON.stringify({ id: `fb-${facebookCalls}` }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    // Networks ordered ['facebook', 'twitter']: first FAILS, second SUCCEEDS!
    const post = {
      id: 'pln-order-check',
      blogId: owner.blogId,
      scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      text: 'Multi-destination order preservation test',
      firstComment: '',
      media: [],
      networks: ['facebook', 'twitter'] as Array<'facebook' | 'twitter'>,
      status: 'SCHEDULED' as const,
      notes: ''
    };

    const ownerWs = (await repo.getUserById(owner.userId))!.workspace;
    // Run 1: Facebook fails, Twitter succeeds
    const run1 = await publishPostToConnectedNetworks({ repo, workspace: ownerWs, post });
    expect(twitterCalls).toBe(1);
    expect(facebookCalls).toBe(1);
    expect(run1.deliveryResults.find((r) => r.network === 'twitter')?.status).toBe('PUBLISHED');
    expect(run1.deliveryResults.find((r) => r.network === 'facebook')?.status).toBe('FAILED');
    post.deliveryResults = run1.deliveryResults;

    // Run 2: Simulate crash right after checkpoint 1 (Facebook retries and still fails -> onDestinationResult fires!)
    let checkpointedResults = post.deliveryResults;
    await expect(
      publishPostToConnectedNetworks({
        repo,
        workspace: ownerWs,
        post,
        onDestinationResult: async (partial) => {
          checkpointedResults = partial;
          throw new Error('Simulated Worker crash after checkpoint 1');
        }
      })
    ).rejects.toThrow('Simulated Worker crash');

    // CRITICAL: checkpoint 1 MUST STILL contain Twitter's earlier PUBLISHED receipt!
    expect(checkpointedResults.find((r) => r.network === 'twitter')?.status).toBe('PUBLISHED');
    post.deliveryResults = checkpointedResults;

    // Run 3: Facebook recovers -> resume MUST NOT re-send to Twitter!
    facebookFails = false;
    const run3 = await publishPostToConnectedNetworks({ repo, workspace: ownerWs, post });
    expect(twitterCalls).toBe(1); // NEVER re-sent!
    expect(facebookCalls).toBe(3); // Attempt 1 (fail) + Attempt 2 (fail+crash) + Attempt 3 (ok)
    expect(run3.allSucceeded).toBe(true);
    expect(run3.deliveryResults.find((r) => r.network === 'twitter')?.status).toBe('PUBLISHED');
    expect(run3.deliveryResults.find((r) => r.network === 'facebook')?.status).toBe('PUBLISHED');

    await app.close();
  });

  it('Audit3 #4 (#51): removal fails closed as REVOKING on grant failure, cleans up on retry, supports /by-user, and blocks concurrent accept-invite', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'team-owner4@beeloft.id', 'Team Owner');
    const collab = await registerUser(app, 'collab4@beeloft.id', 'Collab Four');

    // Invite collab
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Collab Four',
        email: 'collab4@beeloft.id',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    expect(invRes.statusCode).toBe(200);
    const memberId = String(invRes.json().data.id);
    const inviteToken = lastInviteToken();

    const accRes = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      headers: { cookie: collab.cookie },
      payload: { token: inviteToken, password: 'Password123!' }
    });
    expect(accRes.statusCode).toBe(200);

    // 1. Simulate DB error during revokeBrandMembershipsByOwnerAndUser
    const origRevoke = repo.revokeBrandMembershipsByOwnerAndUser.bind(repo);
    let failOnce = true;
    vi.spyOn(repo, 'revokeBrandMembershipsByOwnerAndUser').mockImplementation(async (oId, uId) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('Transient D1 failure during revocation');
      }
      return origRevoke(oId, uId);
    });

    const delFail = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${memberId}`,
      headers: { cookie: owner.cookie }
    });
    expect(delFail.statusCode).toBe(500);

    // Member MUST remain visible in roster as REVOKING (so owner can retry), NOT deleted while grant lives!
    const ownerAfterFail = (await repo.getUserById(owner.userId))!;
    const revokingMember = ownerAfterFail.workspace.teamMembers.find((m) => m.id === memberId);
    expect(revokingMember?.status).toBe('REVOKING');

    // AND collab access is ALREADY blocked because brandAccess requires ACTIVE roster row!
    const blockedRead = await app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${owner.blogId}`,
      headers: { cookie: collab.cookie }
    });
    expect([403, 404]).toContain(blockedRead.statusCode);

    // Retry removal succeeds and clears both roster row and grant
    const delRetry = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/${memberId}`,
      headers: { cookie: owner.cookie }
    });
    expect(delRetry.statusCode).toBe(200);
    expect(
      (await repo.getUserById(owner.userId))!.workspace.teamMembers.some((m) => m.id === memberId)
    ).toBe(false);
    expect(await repo.listBrandMembershipsForUser(collab.userId)).toHaveLength(0);

    // 2. Concurrent revoke during ACCEPTING prevents grantBrandMembershipsAndMarkAccepted from granting!
    const inv2 = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Collab Race',
        email: 'collab4@beeloft.id',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    const memberId2 = String(inv2.json().data.id);
    const token2 = lastInviteToken();
    const claimState = await repo.claimInvitationAcceptance(token2);
    expect(claimState).toBe('claimed');
    expect((await repo.getInvitation(token2))?.status).toBe('ACCEPTING');

    // Owner revokes invite mid-flight before accept-invite finishes granting
    await repo.revokeInvitationsForMember(owner.userId, memberId2, 'collab4@beeloft.id');
    const granted = await repo.grantBrandMembershipsAndMarkAccepted(token2, [
      {
        userId: collab.userId,
        ownerUserId: owner.userId,
        blogId: owner.blogId,
        role: 'EDITOR',
        createdAt: new Date().toISOString()
      }
    ]);
    expect(granted).toBe(false);
    expect(await repo.listBrandMembershipsForUser(collab.userId)).toHaveLength(0);

    // 3. Direct removal by collaborator userId (/by-user/:userId) cleans up orphan/active access
    sqlite
      .prepare(
        `INSERT INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
         VALUES (?, ?, ?, 'EDITOR', ?)`
      )
      .run(collab.userId, owner.userId, owner.blogId, new Date().toISOString());
    const byUserDel = await app.inject({
      method: 'DELETE',
      url: `/api/v2/user-management/by-user/${collab.userId}`,
      headers: { cookie: owner.cookie }
    });
    expect(byUserDel.statusCode).toBe(200);
    expect(await repo.listBrandMembershipsForUser(collab.userId)).toHaveLength(0);

    await app.close();
  });

  it('Audit3 #5 (#52): bounds cold-start ensureReady backfill to a single page and completes all users via paged backfillDerivedIndexes', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    for (const file of [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql',
      '0007_audit3_hardening.sql'
    ]) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    const nowIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 120_000).toISOString();

    // Seed 26 legacy users with due scheduled posts directly into users table (no scheduled_posts rows yet)
    for (let i = 1; i <= 26; i += 1) {
      const uid = 200000 + i;
      const bid = 950000 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId: bid,
        email: `paged${i}@beeloft.id`,
        name: `Paged User ${i}`,
        apiToken: `bm_live_paged_${i}`,
        plan: 'STARTER',
        startTrial: false,
        isAdmin: false,
        emailVerified: true,
        origin: 'https://beeloftmetric.biz.id'
      });
      ws.plannerPosts.push({
        id: `pln-paged-${i}`,
        blogId: bid,
        scheduledAt: pastIso,
        text: `Due post ${i}`,
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      });
      sqlite
        .prepare(
          `INSERT INTO users (
             user_id, email, name, password_hash, password_salt, role, plan, api_token,
             email_verified, workspace_json, created_at, updated_at
           ) VALUES (?, ?, ?, 'hash', 'salt', 'USER', 'STARTER', ?, 1, ?, ?, ?)`
        )
        .run(
          uid,
          `paged${i}@beeloft.id`,
          `Paged User ${i}`,
          `bm_live_paged_${i}`,
          JSON.stringify(ws),
          nowIso,
          nowIso
        );
    }

    const repo = new D1PlatformRepository(db);
    // First DB request triggers bounded inline init (<= 20 users, NOT all 26 in one unbounded query!)
    await repo.getUserById(200001);
    const afterColdStart = sqlite.prepare('SELECT COUNT(*) as c FROM scheduled_posts').get() as {
      c: number;
    };
    expect(afterColdStart.c).toBeLessThanOrEqual(20);
    expect(afterColdStart.c).toBeGreaterThan(0);

    // Paged maintenance finishes the rest with batchSize: 10
    const pageResult = await repo.backfillDerivedIndexes({ batchSize: 10 });
    expect(pageResult.completed).toBe(true);
    const afterFull = sqlite.prepare('SELECT COUNT(*) as c FROM scheduled_posts').get() as {
      c: number;
    };
    expect(afterFull.c).toBe(26);
  });

  it('Audit3 #6 (#53): crash mid-telemetry scrub still invalidates exposed tokens via pending_token_invalidations and preserves concurrent user edits', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const user = await registerUser(app, 'scrub6@beeloft.id', 'Scrub Victim');
    const row = (await repo.getUserById(user.userId))!;
    const exposedVerifyTok = 'tok_verify_leaked_12345';
    const exposedResetTok = 'tok_reset_leaked_67890';
    row.verificationToken = exposedVerifyTok;
    row.workspace.attributionEvents.push({
      id: 'att-leak-1',
      visitorId: 'v1',
      sessionId: 's1',
      type: 'event',
      path: `/new-password?token=${exposedResetTok}`,
      eventName: 'page_view',
      utmSource: null,
      utmMedium: null,
      referral: null,
      timestamp: new Date().toISOString()
    });
    await repo.saveUser(row);
    const exposedResetHash = await sha256Hex(exposedResetTok);
    await repo.createPasswordReset({
      tokenHash: exposedResetHash,
      userId: user.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: new Date().toISOString(),
      used: false
    });

    // Inject exposed URL directly into web_events AND simulate partial crash where pending_token_invalidations was queued
    sqlite
      .prepare(
        `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, created_at)
         VALUES ('ev-leak-1', ?, 'v1', 's1', 'event', ?, 'page_view', ?)`
      )
      .run(user.blogId, `/activate-user?token=${exposedVerifyTok}`, new Date().toISOString());

    // Mark scrub incomplete so scrubHistoricalTelemetry processes fresh
    sqlite.prepare("DELETE FROM platform_meta WHERE key = 'telemetry_scrub_v3'").run();

    // First scrub pass: verify exposed tokens are queued and invalidated, and URLs are redacted
    const scrubRes = await repo.scrubHistoricalTelemetry({ batchSize: 10 });
    expect(scrubRes.scrubbedWebEvents).toBeGreaterThanOrEqual(1);
    expect(scrubRes.scrubbedWorkspaces).toBeGreaterThanOrEqual(1);
    expect(scrubRes.invalidatedTokens).toBeGreaterThanOrEqual(2);
    expect(scrubRes.pendingInvalidationsRemaining).toBe(0);

    // Verification token MUST be cleared and password reset token MUST be marked used
    const scrubbedUser = (await repo.getUserById(user.userId))!;
    expect(scrubbedUser.verificationToken).toBeNull();
    expect((await repo.getPasswordReset(exposedResetHash))?.used).toBe(true);
    expect(scrubbedUser.workspace.attributionEvents[0].path).toBe('/auth/redacted');

    // Simulate a pending invalidation left over from a crash after URL redaction: next scrub MUST drain it!
    const postCrashTok = 'tok_post_crash_999';
    const postCrashHash = await sha256Hex(postCrashTok);
    await repo.createPasswordReset({
      tokenHash: postCrashHash,
      userId: user.userId,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: new Date().toISOString(),
      used: false
    });
    sqlite
      .prepare(
        `INSERT INTO pending_token_invalidations (dedup_key, kind, token, created_at)
         VALUES (?, 'reset', ?, ?)`
      )
      .run(await sha256Hex(`reset:${postCrashTok}`), postCrashTok, new Date().toISOString());
    const drainRes = await repo.scrubHistoricalTelemetry({ batchSize: 10 });
    expect(drainRes.invalidatedTokens).toBeGreaterThanOrEqual(1);
    expect((await repo.getPasswordReset(postCrashHash))?.used).toBe(true);

    // Concurrent user edit preservation during workspace scrub: edit user name and verify scrub uses atomic mutation
    scrubbedUser.workspace.attributionEvents.push({
      id: 'att-leak-2',
      visitorId: 'v2',
      sessionId: 's2',
      type: 'event',
      path: '/activate-user?token=another_leak',
      eventName: 'page_view',
      utmSource: null,
      utmMedium: null,
      referral: null,
      timestamp: new Date().toISOString()
    });
    await repo.saveUser(scrubbedUser);

    const freshBeforeConcurrent = (await repo.getUserById(user.userId))!;
    freshBeforeConcurrent.name = 'Concurrent Edited Name';
    await Promise.all([
      repo.saveUser(freshBeforeConcurrent),
      repo.scrubHistoricalTelemetry({ batchSize: 10 })
    ]);
    const finalUser = (await repo.getUserById(user.userId))!;
    expect(finalUser.name).toBe('Concurrent Edited Name');
    expect(
      finalUser.workspace.attributionEvents.every((e) => !e.path.includes('another_leak'))
    ).toBe(true);

    await app.close();
  });

  it('Audit3 #7 (#54): checkout enforces coupon planTarget and rejects mismatched plans without consuming redemptions', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { STRIPE_SECRET_KEY: 'sk_test_audit3_coupon' });

    const buyer = await registerUser(app, 'coupon-buyer@beeloft.id', 'Coupon Buyer');
    const meta = await repo.getGlobalMeta();
    meta.coupons.push({
      id: 'cpn-starter-only',
      code: 'STARTER50',
      discountPct: 50,
      planTarget: 'STARTER',
      redemptions: 0,
      maxRedemptions: 10,
      active: true
    });
    await repo.saveGlobalMeta(meta);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('api.stripe.com/v1/checkout/sessions')) {
        return new Response(
          JSON.stringify({ id: 'cs_test_starter50', url: 'https://checkout.stripe.com/c/pay/cs_test_starter50' }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    });

    // Mismatched plan (ADVANCED) MUST be rejected with 400 and ZERO redemptions consumed
    const wrongPlan = await app.inject({
      method: 'POST',
      url: '/api/v2/billing/checkout',
      headers: { cookie: buyer.cookie },
      payload: { plan: 'ADVANCED', provider: 'stripe', couponCode: 'STARTER50' }
    });
    expect(wrongPlan.statusCode).toBe(400);
    expect(String(wrongPlan.json().error)).toContain('STARTER');
    expect(await repo.countCouponRedemptions('STARTER50')).toBe(0);

    // Matching plan (STARTER / Creator = $5/mo) succeeds and applies 50% discount ($2.5)
    const rightPlan = await app.inject({
      method: 'POST',
      url: '/api/v2/billing/checkout',
      headers: { cookie: buyer.cookie },
      payload: { plan: 'STARTER', provider: 'stripe', couponCode: 'STARTER50' }
    });
    expect(rightPlan.statusCode).toBe(200);
    expect(rightPlan.json().data.order.amountUsd).toBe(2.5);
    expect(await repo.countCouponRedemptions('STARTER50')).toBe(1);

    await app.close();
  });

  it('Audit3 #8 (#55): Instagram multi-image post publishes real CAROUSEL children and rejects >10 images', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'ig-carousel@beeloft.id', 'IG Carousel');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_graph_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_user_888',
      accountName: '@carouselbrand',
      updatedAt: new Date().toISOString()
    });

    // Reject >10 images upfront on create
    const tooMany = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
        text: 'Too many photos',
        networks: ['instagram'],
        media: Array.from({ length: 11 }, (_, i) => ({
          id: `img-${i + 1}`,
          url: `https://cdn.beeloftmetric.biz.id/photo-${i + 1}.jpg`,
          type: 'IMAGE'
        }))
      }
    });
    expect(tooMany.statusCode).toBe(400);
    expect(String(tooMany.json().error)).toContain('10');

    // Publish 2-image Instagram Carousel -> MUST create 2 carousel child containers, 1 CAROUSEL parent, then media_publish
    const graphCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let containerSeq = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      graphCalls.push({ url, body });
      containerSeq += 1;
      return new Response(JSON.stringify({ id: `ig_node_${containerSeq}` }), { status: 200 });
    });

    const igOwnerWs = (await repo.getUserById(owner.userId))!.workspace;
    const pub = await publishPostToConnectedNetworks({
      repo,
      workspace: igOwnerWs,
      post: {
        id: 'pln-ig-2img',
        blogId: owner.blogId,
        scheduledAt: new Date().toISOString(),
        text: 'Two-slide Instagram carousel!',
        firstComment: '',
        media: [
          { id: 'att-1', url: 'https://cdn.beeloftmetric.biz.id/slide1.jpg', type: 'IMAGE' },
          { id: 'att-2', url: 'https://cdn.beeloftmetric.biz.id/slide2.jpg', type: 'IMAGE' }
        ],
        networks: ['instagram'],
        status: 'SCHEDULED',
        notes: ''
      }
    });

    expect(pub.allSucceeded).toBe(true);
    const igResult = pub.deliveryResults.find((r) => r.network === 'instagram')!;
    expect(igResult.status).toBe('PUBLISHED');
    expect(igResult.acceptedAttachmentIds).toEqual(['att-1', 'att-2']);

    // Verify exact Meta Graph sequence: 2 child items + 1 CAROUSEL container + 1 media_publish = 4 calls
    expect(graphCalls).toHaveLength(4);
    expect(graphCalls[0].url).toContain('/ig_user_888/media');
    expect(graphCalls[0].body.is_carousel_item).toBe(true);
    expect(graphCalls[0].body.image_url).toBe('https://cdn.beeloftmetric.biz.id/slide1.jpg');
    expect(graphCalls[1].body.is_carousel_item).toBe(true);
    expect(graphCalls[1].body.image_url).toBe('https://cdn.beeloftmetric.biz.id/slide2.jpg');
    expect(graphCalls[2].body.media_type).toBe('CAROUSEL');
    expect(graphCalls[2].body.children).toBe('ig_node_1,ig_node_2');
    expect(graphCalls[3].url).toContain('/ig_user_888/media_publish');
    expect(graphCalls[3].body.creation_id).toBe('ig_node_3');

    await app.close();
  });

  it('Audit3 #9 (#56): dual-key decryption handles interrupted mid-flight encryption key rotation and resumes cleanly', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const keyV1 = 'v1-production-encryption-key-32bytes!';
    const keyV2 = 'v2-rotated-production-key-32bytes!!!';

    // 1. Store 2 users + 2 OAuth credentials encrypted under keyV1
    const repoV1 = new D1PlatformRepository(db, {
      encryptionKey: keyV1,
      requireEncryptionKey: true
    });
    const appV1 = await buildApp(repoV1);
    const u1 = await registerUser(appV1, 'rot1@beeloft.id', 'Rot One');
    const u2 = await registerUser(appV1, 'rot2@beeloft.id', 'Rot Two');
    await repoV1.saveOAuthCredential({
      blogId: u1.blogId,
      userId: u1.userId,
      network: 'twitter',
      accessToken: 'secret_token_one',
      refreshToken: 'ref_one',
      expiresAt: null,
      accountId: 'tw-rot-1',
      accountName: '@rot1',
      updatedAt: new Date().toISOString()
    });
    await repoV1.saveOAuthCredential({
      blogId: u2.blogId,
      userId: u2.userId,
      network: 'twitter',
      accessToken: 'secret_token_two',
      refreshToken: 'ref_two',
      expiresAt: null,
      accountId: 'tw-rot-2',
      accountName: '@rot2',
      updatedAt: new Date().toISOString()
    });
    await appV1.close();

    // 2. Simulate interrupted rotation: ONLY u1's credential is encrypted with keyV2 while u2 stays on keyV1!
    const u1ReencAccess = await encryptAtRest('secret_token_one', keyV2, { requireKey: true });
    const u1ReencRefresh = await encryptAtRest('ref_one', keyV2, { requireKey: true });
    sqlite
      .prepare('UPDATE oauth_credentials SET access_token = ?, refresh_token = ? WHERE blog_id = ?')
      .run(u1ReencAccess, u1ReencRefresh, u1.blogId);

    // 3. Open repo with new keyV2 + previousEncryptionKeys: [keyV1] -> BOTH accounts read cleanly!
    const repoDual = new D1PlatformRepository(db, {
      encryptionKey: keyV2,
      previousEncryptionKeys: [keyV1],
      requireEncryptionKey: true
    });
    expect((await repoDual.getOAuthCredential(u1.blogId, 'twitter'))?.accessToken).toBe(
      'secret_token_one'
    );
    expect((await repoDual.getOAuthCredential(u2.blogId, 'twitter'))?.accessToken).toBe(
      'secret_token_two'
    );

    // 4. Resume re-encryption across all stored credentials -> rotates ONLY remaining u2 row, skips u1!
    const rotSummary = await repoDual.reencryptStoredCredentials(keyV2, { batchSize: 1 });
    expect(rotSummary.oauthCredentialsUpdated).toBe(1);
    const secondPass = await repoDual.reencryptStoredCredentials(keyV2, { batchSize: 1 });
    expect(secondPass.oauthCredentialsUpdated).toBe(0);

    // 5. Drop keyV1 fallback completely -> BOTH accounts now decrypt with keyV2 alone!
    const repoV2Only = new D1PlatformRepository(db, {
      encryptionKey: keyV2,
      requireEncryptionKey: true
    });
    expect((await repoV2Only.getOAuthCredential(u1.blogId, 'twitter'))?.accessToken).toBe(
      'secret_token_one'
    );
    expect((await repoV2Only.getOAuthCredential(u2.blogId, 'twitter'))?.accessToken).toBe(
      'secret_token_two'
    );
    expect((await repoV2Only.getUserById(u1.userId))?.email).toBe('rot1@beeloft.id');
    expect((await repoV2Only.getUserById(u2.userId))?.email).toBe('rot2@beeloft.id');
  });

  it('Audit3 #10 (#57): comment webhook recovers missing flow on redelivery and retries transient FAILED outbound DM via scheduler', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const webhookSecret = 'whsec_audit3_flow_outbox_test';
    const app = await buildApp(repo, { META_APP_SECRET: webhookSecret });

    const owner = await registerUser(app, 'flow-outbox@beeloft.id', 'Flow Outbox');
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_dm_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_biz_555',
      accountName: '@flowbrand',
      updatedAt: new Date().toISOString()
    });

    // Create active Comment-to-DM flow matching "PRICE"
    const flowRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        name: 'Price DM Auto',
        network: 'instagram',
        commentTrigger: 'withKeywords',
        keywords: ['PRICE'],
        dmText: 'Here is our pricing sheet:',
        buttonUrl: 'https://beeloftmetric.biz.id/pricing'
      }
    });
    expect(flowRes.statusCode).toBe(200);

    const payloadObj = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_555',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_outbox_777',
                text: 'Can you share the PRICE please?',
                from: { id: 'sender_777', username: 'lead_user' }
              }
            }
          ]
        }
      ]
    };
    const rawBody = JSON.stringify(payloadObj);
    const sig = `sha256=${await hmacSha256Hex(webhookSecret, rawBody)}`;

    // Fail the same atomic enqueue path used by webhooks, after the inbox write.
    vi.spyOn(repo, 'enqueueFlowDeliveriesAtomic')
      .mockRejectedValueOnce(new Error('Worker died after saving comment before queueing flow'));

    // Outbound Meta Graph call fails transiently on first real attempt, then succeeds on scheduler retry
    let failOutbound = true;
    const outboundCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      outboundCalls.push(String(input));
      if (failOutbound) {
        return new Response(JSON.stringify({ error: { message: 'Meta 503 transient' } }), {
          status: 503
        });
      }
      return new Response(JSON.stringify({ message_id: 'mid_recovered_777' }), { status: 200 });
    });

    const firstAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sig
      },
      payload: rawBody
    });
    expect(firstAttempt.statusCode).toBe(500);
    // Inbox comment was already persisted, zero outbound sent yet
    const afterCrashUser = (await repo.getUserById(owner.userId))!;
    expect(afterCrashUser.workspace.inboxThreads).toHaveLength(1);
    expect(afterCrashUser.workspace.inboxThreads[0].messages).toHaveLength(1);
    expect(outboundCalls).toHaveLength(0);

    // 2. Meta redelivers the same webhook -> MUST NOT duplicate inbox comment, MUST queue flow & attempt delivery (which gets 503)
    const redelivery = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sig
      },
      payload: rawBody
    });
    expect(redelivery.statusCode).toBe(200);
    expect(redelivery.json().deduplicatedEvents).toBe(1);
    expect(redelivery.json().triggeredFlows).toBe(1);
    expect(redelivery.json().deliveredFlows).toBe(0);
    expect(outboundCalls).toHaveLength(1);

    // Inbox comment STILL has only 1 contact message (zero duplication)
    const afterRedelivery = (await repo.getUserById(owner.userId))!;
    expect(
      afterRedelivery.workspace.inboxThreads[0].messages.filter((m) => m.sender === 'contact')
    ).toHaveLength(1);

    // Delivery row MUST stay FAILED (retryable), NOT marked SENT
    const pendingRow = sqlite
      .prepare('SELECT status, attempts FROM pending_flow_deliveries LIMIT 1')
      .get() as { status: string; attempts: number };
    expect(pendingRow.status).toBe('FAILED');
    expect(pendingRow.attempts).toBe(1);

    // 3. Make retry due immediately and recover Meta API -> runScheduledJobs delivers the DM!
    sqlite
      .prepare("UPDATE pending_flow_deliveries SET next_retry_at = '2020-01-01T00:00:00.000Z'")
      .run();
    failOutbound = false;
    await runScheduledJobs(repo);

    expect(outboundCalls).toHaveLength(2);
    const completedRow = sqlite
      .prepare('SELECT status FROM pending_flow_deliveries LIMIT 1')
      .get() as { status: string };
    expect(completedRow.status).toBe('SENT');

    const finalOwner = (await repo.getUserById(owner.userId))!;
    const sentOperatorMsgs = finalOwner.workspace.inboxThreads[0].messages.filter(
      (m) => m.sender === 'operator' && m.deliveryStatus === 'SENT'
    );
    expect(sentOperatorMsgs).toHaveLength(1);
    expect(sentOperatorMsgs[0].externalMessageId).toBe('mid_recovered_777');

    await app.close();
  });
});
