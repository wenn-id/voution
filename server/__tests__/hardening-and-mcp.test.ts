import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { NodeFilePlatformRepository } from '../storage/nodeFileRepository.js';
import { MCP_PROMPTS, MCP_TOOL_DEFINITIONS } from '../services/mcpServer.js';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  creds: { name: string; email: string; password: string }
): Promise<{ cookie: string; apiToken: string; userId: number; primaryBlogId: number }> {
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: creds
  });
  expect(reg.statusCode).toBe(200);
  const body = reg.json();
  const cookie = extractCookieHeader(reg.headers['set-cookie']);
  const apiToken = await verifyAndIssueTestApiToken({
    app,
    cookie,
    email: creds.email,
    password: creds.password
  });
  return {
    cookie,
    apiToken,
    userId: body.user.userId as number,
    primaryBlogId: body.primaryBlogId as number
  };
}

describe('Hardening & Universal AI Agent Connector (MCP + OpenAPI + 6-Gate Approval)', { timeout: 20000 }, () => {
  let tmpDir: string;
  let dbFile: string;
  const origFetch = globalThis.fetch;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beeloft-mcp-'));
    dbFile = path.join(tmpDir, 'platform-db.json');
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('hardens token rotation (session-only, atomic, rate-limited 429) and scope updates (no self-escalation)', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo);
    const owner = await registerUser(app, {
      name: 'UMKM Owner',
      email: 'owner@kopinusantara.id',
      password: 'StrongPassword123!'
    });

    // API token cannot rotate itself
    const tokenRotByToken = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { confirmWord: 'REGENERATE' }
    });
    expect(tokenRotByToken.statusCode).toBe(403);
    expect(tokenRotByToken.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // API token cannot escalate its own MCP scopes
    const scopeEsc = await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { scopes: ['mcp:planner:publish'] }
    });
    expect(scopeEsc.statusCode).toBe(403);
    expect(scopeEsc.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // Unknown scope rejected with 400
    const badScope = await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie: owner.cookie },
      payload: { scopes: ['mcp:admin:nuke'] }
    });
    expect(badScope.statusCode).toBe(400);

    // Valid scope update persists atomically
    const goodScope = await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie: owner.cookie },
      payload: { scopes: ['mcp:brands:read', 'mcp:evolution:read', 'mcp:goals:write'] }
    });
    expect(goodScope.statusCode).toBe(200);
    expect(goodScope.json().data.approvedMcpScopes).toEqual([
      'mcp:brands:read',
      'mcp:evolution:read',
      'mcp:goals:write'
    ]);
    expect(Array.isArray(goodScope.json().data.scopeCatalog)).toBe(true);

    // Token rotation enforces max 5 rotations / 10 min (1 used during initial token issuance above + 4 more = 5)
    let latestToken = owner.apiToken;
    for (let i = 0; i < 4; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v2/settings/users/tokens/regenerate',
        headers: { cookie: owner.cookie },
        payload: { confirmWord: 'REGENERATE', currentPassword: 'StrongPassword123!' }
      });
      expect(r.statusCode).toBe(200);
      expect(r.json().data.token).not.toBe(latestToken);
      latestToken = r.json().data.token;
    }
    const sixth = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/tokens/regenerate',
      headers: { cookie: owner.cookie },
      payload: { confirmWord: 'REGENERATE', currentPassword: 'StrongPassword123!' }
    });
    expect(sixth.statusCode).toBe(429);

    // Atomic notification read check
    const u = (await repo.getUserById(owner.userId))!;
    u.workspace.notifications.unshift({
      id: 'ntf-atomic-1',
      title: 'Test alert',
      body: 'Body',
      category: 'unread',
      createdAt: new Date().toISOString(),
      read: false
    });
    await repo.saveUser(u);
    const markRead = await app.inject({
      method: 'POST',
      url: '/api/v2/notifications/ntf-atomic-1/read',
      headers: { cookie: owner.cookie }
    });
    expect(markRead.statusCode).toBe(200);
    const afterRead = (await repo.getUserById(owner.userId))!;
    expect(afterRead.workspace.notifications.find((n) => n.id === 'ntf-atomic-1')?.read).toBe(true);
  });

  it('serves MCP discovery, SSE 405, JSON-RPC lifecycle, scope denial + audit log, read & safe-write tools, and OpenAPI 3.1', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo);
    const owner = await registerUser(app, {
      name: 'Brand Owner',
      email: 'owner@batikmodern.id',
      password: 'StrongPassword123!'
    });

    // Public discovery on GET /mcp
    const disc = await app.inject({ method: 'GET', url: '/mcp' });
    expect(disc.statusCode).toBe(200);
    expect(disc.json().transport).toBe('streamable-http');
    expect(disc.json().toolsCount).toBe(18);
    expect(disc.json().promptsCount).toBe(3);

    // GET /mcp with SSE accept returns 405
    const sse = await app.inject({
      method: 'GET',
      url: '/mcp',
      headers: { accept: 'text/event-stream' }
    });
    expect(sse.statusCode).toBe(405);

    // DELETE /mcp returns 200
    const del = await app.inject({ method: 'DELETE', url: '/mcp' });
    expect(del.statusCode).toBe(200);

    // POST /mcp without auth returns 401
    const unauth = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize' }
    });
    expect(unauth.statusCode).toBe(401);

    // OpenAPI 3.1 schema
    const oapi = await app.inject({ method: 'GET', url: '/api/v2/openapi.json' });
    expect(oapi.statusCode).toBe(200);
    expect(oapi.json().openapi).toBe('3.1.0');
    expect(oapi.json().paths['/mcp']).toBeTruthy();

    const mcpCall = (payload: Record<string, unknown>, token = owner.apiToken) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${token}` },
        payload
      });

    // initialize + notifications/initialized + tools/list + prompts/list + prompts/get
    const init = await mcpCall({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'vitest', version: '1.0' } }
    });
    expect(init.statusCode).toBe(200);
    expect(init.json().result.protocolVersion).toBe('2025-03-26');
    expect(init.headers['mcp-protocol-version']).toBe('2025-03-26');

    const notif = await mcpCall({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.statusCode).toBe(202);

    const tList = await mcpCall({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(tList.json().result.tools).toHaveLength(MCP_TOOL_DEFINITIONS.length);
    expect(tList.json().result.tools).toHaveLength(18);

    const pList = await mcpCall({ jsonrpc: '2.0', id: 3, method: 'prompts/list' });
    expect(pList.json().result.prompts).toHaveLength(MCP_PROMPTS.length);
    expect(pList.json().result.prompts).toHaveLength(3);

    const pGet = await mcpCall({
      jsonrpc: '2.0',
      id: 4,
      method: 'prompts/get',
      params: { name: 'weekly-umkm-review', arguments: { blogId: owner.primaryBlogId } }
    });
    expect(pGet.json().result.messages[0].content.text).toContain(String(owner.primaryBlogId));

    // Scope enforcement: update_alert_config requires mcp:alerts:write (off by default)
    const denied = await mcpCall({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'update_alert_config', arguments: { blogId: owner.primaryBlogId, config: { enabled: true } } }
    });
    expect(denied.json().error.code).toBe(-32003);
    expect(denied.json().error.data.requiredScope).toBe('mcp:alerts:write');

    // Audit log recorded the denied attempt
    const audit1 = await app.inject({
      method: 'GET',
      url: '/api/v2/settings/users/mcp-audit',
      headers: { cookie: owner.cookie }
    });
    expect(audit1.statusCode).toBe(200);
    expect(audit1.json().data.some((e: { tool: string; status: string }) => e.tool === 'update_alert_config' && e.status === 'denied')).toBe(true);

    // Enable read + safe-write scopes via human browser session
    await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie: owner.cookie },
      payload: {
        scopes: [
          'mcp:brands:read',
          'mcp:evolution:read',
          'mcp:planner:read',
          'mcp:planner:write',
          'mcp:goals:write',
          'mcp:alerts:write'
        ]
      }
    });

    // Read tools: list_brands, get_command_center, get_content_intelligence
    const lb = await mcpCall({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'list_brands', arguments: {} } });
    expect(lb.json().result.isError).toBe(false);
    expect(lb.json().result.structuredContent.count).toBe(1);

    const analyticsUser = (await repo.getUserById(owner.userId))!;
    const analyticsBrand = analyticsUser.workspace.brands.find((b) => b.blogId === owner.primaryBlogId)!;
    analyticsBrand.connections.youtube.connected = true;
    analyticsUser.workspace.metricsSeries[String(owner.primaryBlogId)] = {
      youtube: [{
        date: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
        impressions: 250, reach: 0, interactions: 0, followers: 0, clicks: 0, measuredFields: ['impressions']
      }]
    };
    await repo.saveUser(analyticsUser);
    const bs = await mcpCall({
      jsonrpc: '2.0',
      id: 61,
      method: 'tools/call',
      params: { name: 'get_brand_summary', arguments: { blogId: owner.primaryBlogId, days: 30 } }
    });
    expect(bs.json().result.isError).toBe(false);
    expect(bs.json().result.structuredContent).toMatchObject({
      views: 250, impressions: null, pageviews: null, reach: null, interactions: null, clicks: null
    });
    expect(bs.json().result.structuredContent.metricDefinitions).toEqual(expect.arrayContaining([
      expect.objectContaining({field:'impressions',unit:'views',value:250,formula:'Sum of measured account-days'})
    ]));
    expect(typeof bs.json().result.structuredContent.latestFollowers).toBe('number');

    const cc = await mcpCall({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_command_center', arguments: { blogId: owner.primaryBlogId } }
    });
    expect(cc.json().result.isError).toBe(false);
    expect(cc.json().result.structuredContent.data.monthKey).toMatch(/^\d{4}-\d{2}$/);

    const ci = await mcpCall({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'get_content_intelligence', arguments: { blogId: owner.primaryBlogId, days: 30 } }
    });
    expect(ci.json().result.isError).toBe(false);
    expect(Array.isArray(ci.json().result.structuredContent.data.pillars)).toBe(true);

    // Safe write: create_planner_post blocks direct PUBLISHED, allows DRAFT
    const blockedPub = await mcpCall({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'create_planner_post',
        arguments: {
          blogId: owner.primaryBlogId,
          text: 'Direct publish attempt',
          scheduledAt: '2026-12-20T10:00:00Z',
          networks: ['instagram'],
          status: 'PUBLISHED'
        }
      }
    });
    expect(blockedPub.json().result.isError).toBe(true);
    expect(blockedPub.json().result.structuredContent.code).toBe('APPROVAL_REQUIRED');

    const draftRes = await mcpCall({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'create_planner_post',
        arguments: {
          blogId: owner.primaryBlogId,
          text: 'Promo akhir tahun kopi robusta!',
          scheduledAt: '2026-12-20T10:00:00Z',
          networks: ['instagram']
        }
      }
    });
    expect(draftRes.json().result.isError).toBe(false);
    expect(draftRes.json().result.structuredContent.post.status).toBe('DRAFT');

    // Safe write: update_brand_goals_or_pillars
    const goalRes = await mcpCall({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'update_brand_goals_or_pillars',
        arguments: {
          blogId: owner.primaryBlogId,
          mode: 'goals',
          goals: { postsTarget: 16, reachTarget: 50000, followersDeltaTarget: 300, clicksTarget: null }
        }
      }
    });
    expect(goalRes.json().result.isError).toBe(false);
    expect(goalRes.json().result.structuredContent.data.postsTarget).toBe(16);

    // Safe write: update_alert_config blocks SSRF loopback webhook
    const ssrfRes = await mcpCall({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'update_alert_config',
        arguments: {
          blogId: owner.primaryBlogId,
          config: { enabled: true, webhookUrl: 'http://127.0.0.1:8080/hook' }
        }
      }
    });
    expect(ssrfRes.json().result.isError).toBe(true);
    expect(ssrfRes.json().result.structuredContent.code).toBe('INVALID_ALERT_CONFIG');
  });

  it('enforces all 6 human-in-the-loop approval gates for live PUBLISHED post, Inbox reply, and Ad campaign update', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo);
    const owner = await registerUser(app, {
      name: 'Approval Owner',
      email: 'approver@umkm.id',
      password: 'StrongPassword123!'
    });

    // Enable high-privilege opt-in scopes via human browser session
    const scRes = await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie: owner.cookie },
      payload: {
        scopes: [
          'mcp:brands:read',
          'mcp:planner:read',
          'mcp:planner:write',
          'mcp:planner:publish',
          'mcp:inbox:read',
          'mcp:inbox:write',
          'mcp:ads:read',
          'mcp:ads:write'
        ]
      }
    });
    expect(scRes.statusCode).toBe(200);

    // Connect a verified Twitter channel & mock outbound fetch for real publish dispatch
    await repo.saveOAuthCredential({
      blogId: owner.primaryBlogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_live_mock_token',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-100',
      accountName: '@umkm_id',
      updatedAt: new Date().toISOString()
    });
    const storedOwner = (await repo.getUserById(owner.userId))!;
    const brand = storedOwner.workspace.brands.find((b) => b.blogId === owner.primaryBlogId)!;
    brand.connections.twitter = {
      ...brand.connections.twitter,
      connected: true,
      verified: true,
      authMode: 'oauth2',
      accountId: 'tw-100',
      accountHandle: '@umkm_id',
      lastSync: new Date().toISOString()
    };
    storedOwner.workspace.inboxThreads.unshift({
      id: 'thr-test-1',
      blogId: owner.primaryBlogId,
      network: 'twitter',
      channelType: 'DM',
      contactName: 'Budi Santoso',
      contactHandle: '@budi',
      externalSenderId: '998877',
      status: 'UNREAD',
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: 'm1',
          sender: 'customer',
          authorName: 'Budi Santoso',
          text: 'Apakah stok masih ada?',
          sentAt: new Date().toISOString()
        }
      ]
    });
    storedOwner.workspace.adCampaigns.unshift({
      id: 'cmp-local-1',
      blogId: owner.primaryBlogId,
      platform: 'metaAds',
      name: 'Promo Lebaran',
      objective: 'Conversions',
      status: 'ACTIVE',
      dailyBudget: 150000,
      spend: 500000,
      impressions: 20000,
      clicks: 450,
      conversions: 25,
      revenue: 2500000,
      source: 'local',
      currency: 'IDR'
    });
    await repo.saveUser(storedOwner);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.x.com/2/tweets') || url.includes('api.twitter.com/2/tweets')) {
        return new Response(JSON.stringify({ data: { id: 'tweet-9001' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/dm_conversations/with/')) {
        return new Response(JSON.stringify({ data: { dm_event_id: 'dm-555' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    const mcpCall = (name: string, args: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${owner.apiToken}` },
        payload: { jsonrpc: '2.0', id: Math.random(), method: 'tools/call', params: { name, arguments: args } }
      });

    // 1. Agent queues a live publish request
    const qPub = await mcpCall('request_publish_approval', {
      blogId: owner.primaryBlogId,
      text: 'Menu baru Es Kopi Gula Aren sudah rilis hari ini!',
      networks: ['twitter'],
      note: 'Siap publish setelah review owner'
    });
    expect(qPub.statusCode).toBe(200);
    const qPubData = qPub.json().result.structuredContent;
    expect(qPubData.status).toBe('PENDING_HUMAN_APPROVAL');
    const taskId = qPubData.taskId as string;
    const postId = qPubData.postId as string;

    // 2. Direct REST publish bypass via API token MUST fail with 403 APPROVAL_REQUIRED
    const bypassRest = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { status: 'PUBLISHED' }
    });
    expect(bypassRest.statusCode).toBe(403);
    expect(bypassRest.json().code).toBe('APPROVAL_REQUIRED');

    // 3. Self-approval via API token MUST fail with 403 HUMAN_SESSION_REQUIRED
    const selfApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { status: 'APPROVED' }
    });
    expect(selfApprove.statusCode).toBe(403);
    expect(selfApprove.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // 4. Executing while still PENDING MUST fail
    const execPending = await mcpCall('execute_approved_action', { taskId });
    expect(execPending.json().result.isError).toBe(true);
    expect(execPending.json().result.structuredContent.code).toBe('APPROVAL_NOT_GRANTED');

    // 5. Human approves via browser session cookie -> post stays DRAFT (no cron race!)
    const humanApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED', reviewerNote: 'Approved copy v1' }
    });
    expect(humanApprove.statusCode).toBe(200);
    expect(humanApprove.json().data.approvedVia).toBe('human_session');

    const ownerAfterApprove = (await repo.getUserById(owner.userId))!;
    expect(ownerAfterApprove.workspace.plannerPosts.find((p) => p.id === postId)?.status).toBe('DRAFT');

    // 6. Editing post by 1 character after approval MUST invalidate execution (APPROVAL_STALE_REVISION)
    const editAfterApprove = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Menu baru Es Kopi Gula Aren sudah rilis hari ini!!' }
    });
    expect(editAfterApprove.statusCode).toBe(200);

    const execStale = await mcpCall('execute_approved_action', { taskId });
    expect(execStale.json().result.isError).toBe(true);
    expect(execStale.json().result.structuredContent.code).toBe('APPROVAL_STALE_REVISION');

    // 7. Queue fresh approval for the updated draft, approve via human session, execute ONCE -> PUBLISHED
    const qPub2 = await mcpCall('request_publish_approval', {
      blogId: owner.primaryBlogId,
      postId
    });
    const taskId2 = qPub2.json().result.structuredContent.taskId as string;

    const humanApprove2 = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId2}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(humanApprove2.statusCode).toBe(200);

    const checkReady = await mcpCall('get_approval_status', { taskId: taskId2 });
    expect(checkReady.json().result.structuredContent.readyToExecute).toBe(true);

    const execLive = await mcpCall('execute_approved_action', { taskId: taskId2 });
    expect(execLive.json().result.isError).toBe(false);
    expect(execLive.json().result.structuredContent.postStatus).toBe('PUBLISHED');
    expect(execLive.json().result.structuredContent.consumedAt).toBeTruthy();

    // 8. Replay same taskId MUST be blocked (APPROVAL_ALREADY_CONSUMED)
    const replay = await mcpCall('execute_approved_action', { taskId: taskId2 });
    expect(replay.json().result.isError).toBe(true);
    expect(replay.json().result.structuredContent.code).toBe('APPROVAL_ALREADY_CONSUMED');

    // 9. Modifying an executed task MUST return 409 TASK_ALREADY_EXECUTED
    const reopenExecuted = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId2}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PENDING' }
    });
    expect(reopenExecuted.statusCode).toBe(409);
    expect(reopenExecuted.json().code).toBe('TASK_ALREADY_EXECUTED');

    // 10. Direct REST inbox reply & ad update via API token MUST require approval
    const directInbox = await app.inject({
      method: 'POST',
      url: '/api/v2/inbox/threads/thr-test-1/messages',
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { text: 'Halo kak, stok ready!' }
    });
    expect(directInbox.statusCode).toBe(403);
    expect(directInbox.json().code).toBe('APPROVAL_REQUIRED');

    const directAd = await app.inject({
      method: 'PATCH',
      url: '/api/v2/advertising/campaigns/cmp-local-1',
      headers: { authorization: `Bearer ${owner.apiToken}` },
      payload: { status: 'PAUSED', dailyBudget: 100000, confirmDailyBudget: 100000 }
    });
    expect(directAd.statusCode).toBe(403);
    expect(directAd.json().code).toBe('APPROVAL_REQUIRED');

    // 11. Inbox reply approval flow + Ad campaign update approval flow
    const qInbox = await mcpCall('request_inbox_reply_approval', {
      threadId: 'thr-test-1',
      replyText: 'Halo kak Budi, stok masih tersedia ya!'
    });
    const inboxTaskId = qInbox.json().result.structuredContent.taskId as string;
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${inboxTaskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    const execInbox = await mcpCall('execute_approved_action', { taskId: inboxTaskId });
    expect(execInbox.json().result.isError).toBe(false);
    expect(execInbox.json().result.structuredContent.consumedAt).toBeTruthy();

    const qAd = await mcpCall('request_ad_campaign_approval', {
      campaignId: 'cmp-local-1',
      nextStatus: 'PAUSED',
      nextDailyBudget: 120000
    });
    const adTaskId = qAd.json().result.structuredContent.taskId as string;
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${adTaskId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    const execAd = await mcpCall('execute_approved_action', { taskId: adTaskId });
    expect(execAd.json().result.isError).toBe(false);
    expect(execAd.json().result.structuredContent.campaign.status).toBe('PAUSED');
    expect(execAd.json().result.structuredContent.campaign.dailyBudget).toBe(120000);
  });

  it('blocks CLIENT_REVIEWER collaborators from executing MCP write tools on owner brand', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo);
    const owner = await registerUser(app, {
      name: 'Agency Owner',
      email: 'agency@beeloft.id',
      password: 'StrongPassword123!'
    });
    const reviewer = await registerUser(app, {
      name: 'Client Reviewer',
      email: 'reviewer@client.id',
      password: 'StrongPassword123!'
    });

    // Attach reviewer as ACTIVE CLIENT_REVIEWER on owner's primary brand
    const ownerRow = (await repo.getUserById(owner.userId))!;
    ownerRow.workspace.teamMembers.push({
      id: 'tm-rev-1',
      name: 'Client Reviewer',
      email: 'reviewer@client.id',
      role: 'CLIENT_REVIEWER',
      kind: 'client',
      assignedBrands: [owner.primaryBlogId],
      status: 'ACTIVE',
      collaboratorUserId: reviewer.userId
    });
    await repo.saveUser(ownerRow);

    // Even if reviewer enables mcp:planner:write on their own user account, RBAC denies write on owner's brand
    await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie: reviewer.cookie },
      payload: { scopes: ['mcp:brands:read', 'mcp:planner:write'] }
    });

    const writeAttempt = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${reviewer.apiToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'create_planner_post',
          arguments: {
            blogId: owner.primaryBlogId,
            text: 'Unauthorized collaborator draft',
            scheduledAt: '2026-12-22T09:00:00Z',
            networks: ['instagram']
          }
        }
      }
    });
    expect(writeAttempt.statusCode).toBe(200);
    expect(writeAttempt.json().result.isError).toBe(true);
    expect(writeAttempt.json().result.structuredContent.code).toBe('ACCESS_DENIED');
  });

  it('ships valid secret-free plugin bundle JSON files and frontend stale-response guards', async () => {
    const root = process.cwd();
    const pluginJsonRaw = await fs.readFile(path.join(root, 'plugins/voution/plugin.json'), 'utf8');
    const mcpCfgRaw = await fs.readFile(path.join(root, 'plugins/voution/mcp_config.json'), 'utf8');
    const dotMcpRaw = await fs.readFile(path.join(root, 'plugins/voution/.mcp.json'), 'utf8');
    const skillRaw = await fs.readFile(path.join(root, 'plugins/voution/skills/voution/SKILL.md'), 'utf8');

    const pluginJson = JSON.parse(pluginJsonRaw);
    const mcpCfg = JSON.parse(mcpCfgRaw);
    const dotMcp = JSON.parse(dotMcpRaw);

    expect(pluginJson.name).toBe('voution');
    expect(pluginJson.suggestedPrompts).toHaveLength(3);
    expect(mcpCfg.mcpServers.voution.serverUrl).toBe('https://voution.com/mcp');
    expect(dotMcp.mcpServers.voution.url).toBe('https://voution.com/mcp');

    for (const raw of [pluginJsonRaw, mcpCfgRaw, dotMcpRaw, skillRaw]) {
      expect(raw).not.toMatch(/bm_live_\d+_[a-zA-Z0-9]+/);
      expect(raw).not.toContain('\u2014');
    }

    for (const viewRel of [
      'src/views/app/InboxView.vue',
      'src/views/app/ReportingView.vue',
      'src/views/app/PlannerView.vue',
      'src/views/app/TasksView.vue'
    ]) {
      const src = await fs.readFile(path.join(root, viewRel), 'utf8');
      expect(src).toContain('createLatestRequestGuard');
      // ticket.accept() sets applied = seq, which makes ticket.isCurrent() return false in finally.
      // Guard against leaving the loading spinner stuck forever after a successful fetch.
      expect(src).not.toMatch(/finally\s*\{[^}]*ticket\.isCurrent\(\)[^}]*loading\.value\s*=\s*false/s);
    }
  });
});
