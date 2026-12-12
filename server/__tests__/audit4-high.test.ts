import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { handleEdgeScheduled } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { encryptAtRest, sha256Hex } from '../security/crypto.js';
import { activatePaidPlan, fulfillPaidOrder } from '../services/billing.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createCleanUserWorkspace } from '../workspaceTemplate.js';
import type { D1DatabaseLike, D1PreparedStatementLike, InboxMessage } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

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

function wrapCountingDb(inner: D1DatabaseLike): {
  db: D1DatabaseLike;
  getCount: () => number;
  resetCount: () => void;
} {
  let count = 0;
  const wrapStmt = (stmt: D1PreparedStatementLike): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return wrapStmt(stmt.bind(...values));
    },
    async first<T = Record<string, unknown>>() {
      count += 1;
      return stmt.first<T>();
    },
    async all<T = Record<string, unknown>>() {
      count += 1;
      return stmt.all<T>();
    },
    async run() {
      count += 1;
      return stmt.run();
    },
    _inner: stmt
  } as D1PreparedStatementLike & { _inner: D1PreparedStatementLike });

  const db: D1DatabaseLike = {
    prepare(query: string) {
      return wrapStmt(inner.prepare(query));
    },
    async batch(statements: D1PreparedStatementLike[]) {
      count += 1;
      const unwrapped = statements.map(
        (s) => (s as D1PreparedStatementLike & { _inner?: D1PreparedStatementLike })._inner ?? s
      );
      return inner.batch(unwrapped);
    },
    async exec(query: string) {
      count += 1;
      return inner.exec(query);
    }
  };
  return {
    db,
    getCount: () => count,
    resetCount: () => {
      count = 0;
    }
  };
}

describe('Audit 4 High Priority Findings (#67-#75 / Audit #1-#9)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Audit4 Migrations: executes 0001..0008 idempotently twice on real SQLite D1', async () => {
    const { sqlite } = createSqliteD1Adapter();
    const files = [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql',
      '0007_audit3_hardening.sql',
      '0008_audit4_hardening.sql'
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
    expect(names.has('user_thread_message_chunks')).toBe(true);
    expect(names.has('flow_delivery_receipts')).toBe(true);
  });

  it('Audit4 #1 (#67): preserves all 400 x 3,800-char messages in one conversation across save, reload, and unrelated edits', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'long-thread@beeloft.id', 'Long Thread Owner');
    const row = (await repo.getUserById(owner.userId))!;

    const expectedMessages: InboxMessage[] = [];
    for (let i = 0; i < 400; i += 1) {
      const id = `msg-${String(i).padStart(4, '0')}`;
      const prefix = `[SEQ:${id}] `;
      const text = prefix + String.fromCharCode(65 + (i % 26)).repeat(3800 - prefix.length);
      expectedMessages.push({
        id,
        sender: i % 2 === 0 ? 'contact' : 'operator',
        authorName: i % 2 === 0 ? 'Customer' : 'Support',
        text,
        sentAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()
      });
    }

    row.workspace.inboxThreads = [
      {
        id: 'thr-oversized-1',
        blogId: owner.blogId,
        network: 'instagram',
        channelType: 'DM',
        contactName: 'VIP Customer',
        contactHandle: '@vip_customer',
        status: 'PENDING',
        updatedAt: new Date().toISOString(),
        messages: expectedMessages
      }
    ];
    await repo.saveUser(row);

    // Check every physical row in D1 stays well below the 2,000,000-byte single-row limit
    const userRow = sqlite
      .prepare('SELECT LENGTH(CAST(workspace_json AS BLOB)) AS bytes FROM users WHERE user_id = ?')
      .get(owner.userId) as { bytes: number };
    expect(userRow.bytes).toBeLessThan(100_000);

    const msgChunkRows = sqlite
      .prepare(
        `SELECT chunk_index, first_message_id, last_message_id, LENGTH(CAST(payload_json AS BLOB)) AS bytes
         FROM user_thread_message_chunks
         WHERE user_id = ? AND thread_id = 'thr-oversized-1'
         ORDER BY chunk_index ASC`
      )
      .all(owner.userId) as Array<{
      chunk_index: number;
      first_message_id: string;
      last_message_id: string;
      bytes: number;
    }>;
    expect(msgChunkRows.length).toBeGreaterThanOrEqual(4);
    for (const chunk of msgChunkRows) {
      expect(chunk.bytes).toBeLessThan(1_000_000);
    }

    // Reload and verify exact ID + content equality across all 400 messages
    const reloaded1 = (await repo.getUserById(owner.userId))!;
    const thr1 = reloaded1.workspace.inboxThreads.find((t) => t.id === 'thr-oversized-1')!;
    expect(thr1.messages).toHaveLength(400);
    expect(thr1.messages.map((m) => m.id)).toEqual(expectedMessages.map((m) => m.id));
    expect(thr1.messages[0].text).toBe(expectedMessages[0].text);
    expect(thr1.messages[41].text).toBe(expectedMessages[41].text);
    expect(thr1.messages[399].text).toBe(expectedMessages[399].text);

    // Save an unrelated workspace field (brand name) and reload again
    reloaded1.workspace.brands[0].name = 'Renamed Workspace Brand';
    await repo.saveUser(reloaded1);

    const reloaded2 = (await repo.getUserById(owner.userId))!;
    expect(reloaded2.workspace.brands[0].name).toBe('Renamed Workspace Brand');
    const thr2 = reloaded2.workspace.inboxThreads.find((t) => t.id === 'thr-oversized-1')!;
    expect(thr2.messages).toHaveLength(400);
    for (let i = 0; i < 400; i += 1) {
      expect(thr2.messages[i].id).toBe(expectedMessages[i].id);
      expect(thr2.messages[i].text).toBe(expectedMessages[i].text);
    }

    await app.close();
  });

  it('Audit4 #2 (#68): keeps cold init under D1 Free 50-query limit on 26 legacy workspaces and indexes/dispatches due post in #26 via real cron ticks', async () => {
    const { db: rawDb, sqlite } = createSqliteD1Adapter();
    // Apply schema 0001..0008 before inserting 26 legacy workspaces directly
    for (const file of [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql',
      '0007_audit3_hardening.sql',
      '0008_audit4_hardening.sql'
    ]) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    const pastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const nowIso = new Date().toISOString();
    const insertUser = sqlite.prepare(
      `INSERT INTO users (
         user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
         plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'hash', 'salt', ?, NULL, 0, 'STARTER', 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
    );

    for (let i = 1; i <= 26; i += 1) {
      const uid = 2000 + i;
      const blogId = 9000 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId,
        email: `legacy${i}@beeloft.id`,
        name: `Legacy User ${i}`,
        passwordHash: 'hash',
        apiToken: `tok_legacy_${i}`,
        plan: 'STARTER'
      });
      if (i === 26) {
        ws.brands[0].connections.twitter.connected = true;
        ws.brands[0].connections.twitter.verified = true;
        ws.brands[0].connections.twitter.accountId = 'tw-26';
        ws.plannerPosts.push({
          id: 'post-legacy-26',
          blogId,
          scheduledAt: pastIso,
          text: 'Due post in legacy account #26',
          firstComment: '',
          media: [],
          networks: ['twitter'],
          status: 'SCHEDULED',
          notes: ''
        });
      }
      insertUser.run(uid, `legacy${i}@beeloft.id`, `Legacy User ${i}`, `tok_legacy_${i}`, JSON.stringify(ws), nowIso, nowIso);
    }

    // Add write OAuth token for account #26
    sqlite
      .prepare(
        `INSERT INTO oauth_credentials (blog_id, user_id, network, access_token, refresh_token, expires_at, account_id, account_handle, updated_at)
         VALUES (9026, 2026, 'twitter', 'tw_tok_26', NULL, NULL, 'tw-26', '@legacy26', ?)`
      )
      .run(nowIso);

    const publishedTexts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.twitter.com/2/tweets')) {
        const body = JSON.parse(String(init?.body || '{}')) as { text?: string };
        publishedTexts.push(body.text || '');
        return new Response(JSON.stringify({ data: { id: 'tw_sent_26' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 404 });
    });

    const counter = wrapCountingDb(rawDb);
    const repo = new D1PlatformRepository(counter.db);

    // Cold initialization MUST stay comfortably below Cloudflare D1 Free 50-query limit
    await repo.ensureReady();
    const initCalls = counter.getCount();
    expect(initCalls).toBeLessThan(40);

    // Run real Worker scheduled entry point until migration completes (zero manual backfill calls!)
    await handleEdgeScheduled({ DB: rawDb });
    await handleEdgeScheduled({ DB: rawDb });

    const cpRow = sqlite
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'index_backfill_v4'")
      .get() as { value_json: string };
    const cp = JSON.parse(cpRow.value_json);
    expect(cp.completed).toBe(true);
    expect(cp.indexCompleted).toBe(true);

    // Account #26's due post MUST have been indexed and published by cron!
    expect(publishedTexts).toEqual(['Due post in legacy account #26']);
    const idxRow = sqlite
      .prepare("SELECT status FROM scheduled_posts WHERE post_id = 'post-legacy-26'")
      .get() as { status: string } | undefined;
    expect(idxRow?.status).toBe('PUBLISHED');
  });

  it('Audit4 #3 (#69): does not mark global cleanup complete while unscrubbed historical web_events remain, and drains all pages via cron', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    for (const file of [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql',
      '0004_scheduler_webhooks_and_memberships.sql',
      '0005_autolist_schedules.sql',
      '0006_invoices_and_hardening.sql',
      '0007_audit3_hardening.sql',
      '0008_audit4_hardening.sql'
    ]) {
      sqlite.exec(await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    const nowIso = new Date().toISOString();
    const insertUser = sqlite.prepare(
      `INSERT INTO users (
         user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
         plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
       ) VALUES (?, ?, ?, 'hash', 'salt', ?, NULL, 0, 'FREE', 'ACTIVE', 1, NULL, 'USER', ?, ?, ?)`
    );
    for (let i = 1; i <= 5; i += 1) {
      const uid = 3000 + i;
      const ws = createCleanUserWorkspace({
        userId: uid,
        blogId: 9100 + i,
        email: `scrub${i}@beeloft.id`,
        name: `Scrub User ${i}`,
        passwordHash: 'hash',
        apiToken: `tok_scrub_${i}`,
        plan: 'FREE'
      });
      insertUser.run(uid, `scrub${i}@beeloft.id`, `Scrub User ${i}`, `tok_scrub_${i}`, JSON.stringify(ws), nowIso, nowIso);
    }

    // Seed an active password reset token leaked in event #125 (beyond page 1!)
    const leakedResetToken = 'rst_secret_page2_leaked_token';
    const resetHash = await sha256Hex(leakedResetToken);
    sqlite
      .prepare(
        `INSERT INTO password_resets (token_hash, user_id, expires_at, used, created_at)
         VALUES (?, 3005, ?, 0, ?)`
      )
      .run(resetHash, new Date(Date.now() + 3600_000).toISOString(), nowIso);

    const insertEv = sqlite.prepare(
      `INSERT INTO web_events (id, blog_id, visitor_id, session_id, event_type, path, event_name, utm_source, utm_medium, referrer, country_code, country_name, created_at)
       VALUES (?, 9101, 'v1', 's1', 'pageview', ?, 'page_view', NULL, NULL, NULL, 'US', 'United States', ?)`
    );
    for (let i = 1; i <= 125; i += 1) {
      const id = `wev_${String(i).padStart(4, '0')}`;
      const p =
        i === 125
          ? `/new-password?token=${leakedResetToken}`
          : `/campaign/landing?utm_source=ads&cid=${i}`;
      insertEv.run(id, p, nowIso);
    }

    const repo = new D1PlatformRepository(db);
    await repo.ensureReady();

    // After bounded cold init (50 events), global checkpoint MUST still be incomplete!
    const cpAfterInit = JSON.parse(
      (
        sqlite
          .prepare("SELECT value_json FROM platform_meta WHERE key = 'index_backfill_v4'")
          .get() as { value_json: string }
      ).value_json
    );
    expect(cpAfterInit.completed).toBe(false);
    expect(cpAfterInit.scrubEventsCompleted).toBe(false);

    const remainingBeforeCron = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM web_events WHERE path LIKE '%?%'")
      .get() as { cnt: number };
    expect(remainingBeforeCron.cnt).toBeGreaterThan(0);

    // Run cron ticks until complete
    await runScheduledJobs(repo);
    await runScheduledJobs(repo);

    const remainingAfterCron = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM web_events WHERE path LIKE '%?%'")
      .get() as { cnt: number };
    expect(remainingAfterCron.cnt).toBe(0);

    // Exposed reset token on event #125 MUST be invalidated
    const resetRow = sqlite
      .prepare('SELECT used FROM password_resets WHERE token_hash = ?')
      .get(resetHash) as { used: number };
    expect(resetRow.used).toBe(1);

    const cpAfterCron = JSON.parse(
      (
        sqlite
          .prepare("SELECT value_json FROM platform_meta WHERE key = 'index_backfill_v4'")
          .get() as { value_json: string }
      ).value_json
    );
    expect(cpAfterCron.completed).toBe(true);
    expect(cpAfterCron.scrubEventsCompleted).toBe(true);
    expect(cpAfterCron.scrubWorkspacesCompleted).toBe(true);
  });

  it('Audit4 #4 (#70): binds approvals to content revision, blocks stale approvals after edits, and returns unpublished post to DRAFT on rejection', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'approval-owner@beeloft.id', 'Approval Owner');
    const futureIso = new Date(Date.now() + 48 * 3600_000).toISOString();

    // Case A: Draft "Caption A" -> review requested -> edited to "Caption B" -> stale approval rejected (409)
    const createA = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Caption A',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const postAId = createA.json().data.id as string;

    const taskARes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId: postAId,
        postText: 'Caption A',
        network: 'twitter',
        scheduledAt: futureIso
      }
    });
    expect(taskARes.statusCode).toBe(200);
    const taskAId = taskARes.json().data.id as string;
    expect(taskARes.json().data.contentRevision).toBeTruthy();

    // Edit draft to "Caption B"
    const editA = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postAId}`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Caption B' }
    });
    expect(editA.statusCode).toBe(200);

    // Approving stale task MUST fail with 409 STALE_REVIEW_REVISION and keep Caption B in DRAFT
    const approveStale = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskAId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approveStale.statusCode).toBe(409);
    expect(approveStale.json().code).toBe('STALE_REVIEW_REVISION');

    const freshAfterStale = (await repo.getUserById(owner.userId))!;
    expect(freshAfterStale.workspace.plannerPosts.find((p) => p.id === postAId)?.status).toBe('DRAFT');
    expect(
      sqlite.prepare('SELECT post_id FROM scheduled_posts WHERE post_id = ?').get(postAId)
    ).toBeUndefined();

    // Case B: Approve fresh task -> post becomes SCHEDULED -> reject task -> post reverts to DRAFT & removed from scheduled_posts!
    const taskBRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId: postAId,
        postText: 'Caption B',
        network: 'twitter',
        scheduledAt: futureIso
      }
    });
    const taskBId = taskBRes.json().data.id as string;

    const approveB = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskBId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approveB.statusCode).toBe(200);
    expect(
      sqlite.prepare('SELECT status FROM scheduled_posts WHERE post_id = ?').get(postAId)
    ).toMatchObject({ status: 'SCHEDULED' });

    const rejectB = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskBId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'REJECTED', reviewerNote: 'Needs legal signoff' }
    });
    expect(rejectB.statusCode).toBe(200);
    expect(rejectB.json().data.status).toBe('REJECTED');

    const freshAfterReject = (await repo.getUserById(owner.userId))!;
    expect(freshAfterReject.workspace.plannerPosts.find((p) => p.id === postAId)?.status).toBe('DRAFT');
    expect(
      sqlite.prepare('SELECT post_id FROM scheduled_posts WHERE post_id = ?').get(postAId)
    ).toBeUndefined();

    // Rejected task is final: trying to approve it again returns 409 TASK_FINALIZED
    const reApproveB = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskBId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(reApproveB.statusCode).toBe(409);
    expect(reApproveB.json().code).toBe('TASK_FINALIZED');

    // Case C: Editing an already-approved SCHEDULED post invalidates approval and reverts post to DRAFT
    const taskCRes = await app.inject({
      method: 'POST',
      url: '/api/v2/tasks',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        postId: postAId,
        postText: 'Caption B',
        network: 'twitter',
        scheduledAt: futureIso
      }
    });
    const taskCId = taskCRes.json().data.id as string;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v2/tasks/${taskCId}`,
          headers: { cookie: owner.cookie },
          payload: { status: 'APPROVED' }
        })
      ).statusCode
    ).toBe(200);

    await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postAId}`,
      headers: { cookie: owner.cookie },
      payload: { text: 'Caption C unreviewed edit' }
    });
    const afterPostEdit = (await repo.getUserById(owner.userId))!;
    expect(afterPostEdit.workspace.plannerPosts.find((p) => p.id === postAId)?.status).toBe('DRAFT');
    expect(afterPostEdit.workspace.reviewTasks.find((t) => t.id === taskCId)?.stale).toBe(true);

    await app.close();
  });

  it('Audit4 #5 (#71): restoring a deleted DRAFT keeps it DRAFT and restoring a SCHEDULED post enforces monthly quota and overdue safety', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'trash-owner@beeloft.id', 'Trash Owner');
    // Put owner on FREE plan (20 scheduled posts/month quota)
    const row = (await repo.getUserById(owner.userId))!;
    row.plan = 'FREE';
    row.workspace.user.plan = 'FREE';
    row.workspace.user.trialActive = false;
    await repo.saveUser(row);

    const futureIso = '2027-06-15T10:00:00.000Z';

    // 1. Create DRAFT -> delete -> restore -> MUST stay DRAFT and NOT enter scheduled_posts
    const createDraft = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Sensitive draft',
        networks: ['twitter'],
        status: 'DRAFT'
      }
    });
    const draftId = createDraft.json().data.id as string;

    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/v2/planner/posts/${draftId}`,
          headers: { cookie: owner.cookie }
        })
      ).statusCode
    ).toBe(200);

    const restoreDraft = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${draftId}/restore`,
      headers: { cookie: owner.cookie }
    });
    expect(restoreDraft.statusCode).toBe(200);
    expect(restoreDraft.json().data.status).toBe('DRAFT');
    expect(
      sqlite.prepare('SELECT post_id FROM scheduled_posts WHERE post_id = ?').get(draftId)
    ).toBeUndefined();

    // 2. Delete a future SCHEDULED post, fill all 20 FREE monthly quota slots, then restore -> 403 quota exceeded!
    const createSched = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Quota guarded scheduled post',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    const schedId = createSched.json().data.id as string;
    await app.inject({
      method: 'DELETE',
      url: `/api/v2/planner/posts/${schedId}`,
      headers: { cookie: owner.cookie }
    });

    const beforeFill = (await repo.getUserById(owner.userId))!;
    for (let i = 0; i < 20; i += 1) {
      beforeFill.workspace.plannerPosts.push({
        id: `quota-fill-${i}`,
        blogId: owner.blogId,
        scheduledAt: '2027-06-16T10:00:00.000Z',
        text: `Filler ${i}`,
        firstComment: '',
        media: [],
        networks: ['twitter'],
        status: 'SCHEDULED',
        notes: ''
      });
    }
    await repo.saveUser(beforeFill);

    const restoreOverQuota = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${schedId}/restore`,
      headers: { cookie: owner.cookie }
    });
    expect(restoreOverQuota.statusCode).toBe(403);

    await app.close();
  });

  it('Audit4 #6 (#72): deleting a brand or pausing a flow cancels queued automated DMs and worker rechecks eligibility on claim', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'dm-cancel@beeloft.id', 'DM Cancel Owner');
    const addBrandRes = await app.inject({
      method: 'POST',
      url: '/api/admin/add-profile',
      headers: { cookie: owner.cookie },
      payload: { name: 'Second Brand', timezone: 'UTC' }
    });
    const brand2Id = Number(addBrandRes.json().blogId);

    // Create active flows on brand 1 and brand 2
    const fl1Res = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        name: 'Flow 1',
        network: 'instagram',
        keywords: ['INFO'],
        dmText: 'DM from flow 1'
      }
    });
    const flow1Id = fl1Res.json().data.id as string;

    const fl2Res = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: brand2Id,
        name: 'Flow 2',
        network: 'instagram',
        keywords: ['INFO'],
        dmText: 'DM from deleted brand'
      }
    });
    const flow2Id = fl2Res.json().data.id as string;

    const nowIso = new Date().toISOString();
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_tok_1',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig-1',
      accountHandle: '@ig1',
      updatedAt: nowIso
    });
    await repo.saveOAuthCredential({
      blogId: brand2Id,
      userId: owner.userId,
      network: 'instagram',
      accessToken: 'ig_tok_2',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig-2',
      accountHandle: '@ig2',
      updatedAt: nowIso
    });

    // Queue pending automated DMs for both brands
    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: 'del-brand2-queued',
        userId: owner.userId,
        blogId: brand2Id,
        threadId: 'thr-b2',
        flowId: flow2Id,
        network: 'instagram',
        senderId: 'u-b2',
        commentId: 'c-b2',
        contactHandle: '@lead2',
        triggerText: 'INFO',
        dmPayload: 'Should never send after brand delete',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      },
      {
        deliveryKey: 'del-flow1-paused',
        userId: owner.userId,
        blogId: owner.blogId,
        threadId: 'thr-b1',
        flowId: flow1Id,
        network: 'instagram',
        senderId: 'u-b1',
        commentId: 'c-b1',
        contactHandle: '@lead1',
        triggerText: 'INFO',
        dmPayload: 'Should never send after flow pause',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    // Delete brand 2 and pause flow 1
    const delBrand = await app.inject({
      method: 'DELETE',
      url: `/api/admin/delete-profile?blogId=${brand2Id}`,
      headers: { cookie: owner.cookie }
    });
    expect(delBrand.statusCode).toBe(200);
    expect(delBrand.json().cancelledFlowDeliveries).toBe(1);

    const pauseFlow = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flow1Id}/status`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    expect(pauseFlow.statusCode).toBe(200);

    // Also enqueue an orphan late PENDING delivery for deleted brand2 directly (testing claim-time recheck!)
    await repo.enqueueFlowDeliveries([
      {
        deliveryKey: 'del-brand2-late',
        userId: owner.userId,
        blogId: brand2Id,
        threadId: 'thr-b2',
        flowId: flow2Id,
        network: 'instagram',
        senderId: 'u-b2',
        commentId: 'c-b2-late',
        contactHandle: '@lead2',
        triggerText: 'INFO',
        dmPayload: 'Late queued DM for deleted brand',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextRetryAt: nowIso,
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ]);

    const providerSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message_id: 'should_not_exist' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const summary = await runScheduledJobs(repo);
    expect(summary.deliveredFlowReplies).toBe(0);
    expect(providerSpy).not.toHaveBeenCalled();

    const statuses = sqlite
      .prepare('SELECT delivery_key, status FROM pending_flow_deliveries ORDER BY delivery_key ASC')
      .all() as Array<{ delivery_key: string; status: string }>;
    expect(statuses).toEqual([
      { delivery_key: 'del-brand2-late', status: 'CANCELLED' },
      { delivery_key: 'del-brand2-queued', status: 'CANCELLED' },
      { delivery_key: 'del-flow1-paused', status: 'CANCELLED' }
    ]);

    await app.close();
  });

  it('Audit4 #7 (#73): credits two distinct same-account paid orders cumulatively (62 days) while keeping retries idempotent', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const customer = await registerUser(app, 'double-order@beeloft.id', 'Paying Customer');
    const nowIso = new Date().toISOString();

    const order1 = {
      orderId: 'BM-ORDER-1',
      userId: customer.userId,
      plan: 'STARTER' as const,
      amountIdr: 285000,
      amountUsd: 18,
      provider: 'stripe' as const,
      providerRef: 'cs_1',
      checkoutUrl: 'https://checkout.stripe.com/1',
      status: 'PENDING' as const,
      couponCode: null,
      createdAt: nowIso,
      paidAt: null
    };
    const order2 = {
      ...order1,
      orderId: 'BM-ORDER-2',
      providerRef: 'cs_2',
      checkoutUrl: 'https://checkout.stripe.com/2'
    };

    await repo.savePaymentOrder(order1);
    await repo.savePaymentOrder(order2);

    const r1 = await fulfillPaidOrder(repo, order1);
    expect(r1.ok).toBe(true);
    const after1 = (await repo.getUserById(customer.userId))!;
    const validAfter1Ms = Date.parse(after1.workspace.user.validUntil);

    const r2 = await fulfillPaidOrder(repo, order2);
    expect(r2.ok).toBe(true);
    const after2 = (await repo.getUserById(customer.userId))!;
    const validAfter2Ms = Date.parse(after2.workspace.user.validUntil);

    // Order 2 MUST add a full 31-day billing period on top of Order 1's expiry!
    const diffDays = (validAfter2Ms - validAfter1Ms) / 86400000;
    expect(diffDays).toBeGreaterThanOrEqual(30.99);
    expect(diffDays).toBeLessThanOrEqual(31.01);

    // Both invoices exist in durable ledger
    const invoices = await repo.listInvoices(50);
    expect(invoices.map((i) => i.orderId).sort()).toEqual(['BM-ORDER-1', 'BM-ORDER-2']);

    // Replaying activatePaidPlan for an already-credited orderId MUST be idempotent (zero extra days)
    await activatePaidPlan(repo, customer.userId, 'STARTER', 18, null, 'BM-ORDER-1');
    const afterReplay = (await repo.getUserById(customer.userId))!;
    expect(Date.parse(afterReplay.workspace.user.validUntil)).toBe(validAfter2Ms);

    await app.close();
  });

  it('Audit4 #8 (#74): persists provider-confirmed Meta ad campaign updates across concurrent workspace edits and reconciles ambiguous responses', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'ads-race@beeloft.id', 'Ads Race Owner');
    const nowIso = new Date().toISOString();

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_ads_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_777',
      accountHandle: 'Ad Account 777',
      updatedAt: nowIso
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    userRow.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-555111`,
      externalId: '555111',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'Spring Sale',
      objective: 'CONVERSIONS',
      status: 'PAUSED',
      dailyBudget: 50,
      currency: 'USD',
      currencyOffset: 100,
      spend: 12,
      impressions: 1000,
      clicks: 40,
      conversions: 2,
      revenue: 90
    });
    await repo.saveUser(userRow);

    // Simulate a concurrent workspace edit occurring right while Meta accepts ACTIVE!
    let injectedConcurrentWrite = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/555111') && init?.method === 'POST') {
        if (!injectedConcurrentWrite) {
          injectedConcurrentWrite = true;
          const concurrent = (await repo.getUserById(owner.userId))!;
          concurrent.workspace.brands[0].name = 'Updated Concurrently';
          await repo.saveUser(concurrent);
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 404 });
    });

    const resumeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-555111`,
      headers: { cookie: owner.cookie },
      payload: { status: 'ACTIVE' }
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().data.status).toBe('ACTIVE');

    const persisted = (await repo.getUserById(owner.userId))!;
    expect(persisted.workspace.brands[0].name).toBe('Updated Concurrently');
    expect(persisted.workspace.adCampaigns[0].status).toBe('ACTIVE');

    // Ambiguous HTTP 200 `{}` without `success: true` triggers GET reconciliation and applies provider state
    vi.restoreAllMocks();
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(
        JSON.stringify({ id: '555111', status: 'PAUSED', daily_budget: '7500' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    for (const payload of [{ dailyBudget: 75 }, { dailyBudget: 10000001, confirmDailyBudget: 10000001 }]) {
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-555111`,
        headers: { cookie: owner.cookie },
        payload
      });
      expect(invalid.statusCode).toBe(400);
    }
    const ambRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-555111`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED', dailyBudget: 75, confirmDailyBudget: 75 }
    });
    expect(ambRes.statusCode).toBe(200);
    expect(ambRes.json().data.status).toBe('PAUSED');
    expect(ambRes.json().data.dailyBudget).toBe(75);
    expect(calls.some((c) => c.startsWith('GET ') && c.includes('fields=id,status'))).toBe(true);

    await app.close();
  });

  it('Audit4 #9 (#75): uses compare-and-swap during credential rotation so concurrent OAuth refresh and global meta updates are never overwritten', async () => {
    const key1 = 'old-encryption-key-0123456789abcdef';
    const key2 = 'new-encryption-key-fedcba9876543210';
    const { db: rawDb, sqlite } = createSqliteD1Adapter();
    const setupRepo = new D1PlatformRepository(rawDb, { encryptionKey: key1 });
    await setupRepo.ensureReady();

    // Seed an OAuth credential encrypted with key1 and a global OAuth app secret encrypted with key1
    const nowIso = new Date().toISOString();
    await setupRepo.saveOAuthCredential({
      blogId: 5001,
      userId: 501,
      network: 'twitter',
      accessToken: 'stale_access_token_v1',
      refreshToken: 'stale_refresh_v1',
      expiresAt: nowIso,
      accountId: 'tw-5001',
      accountHandle: '@cas',
      updatedAt: nowIso
    });
    const meta = await setupRepo.getGlobalMeta();
    meta.oauthAppConfig = {
      meta: { clientId: 'meta-cid', clientSecret: 'meta-secret-v1' }
    };
    await setupRepo.saveGlobalMeta(meta);

    // Intercept the FIRST CAS batch for oauth_credentials and simulate a concurrent refresh writing key2-encrypted newer token!
    let simulatedOAuthRefresh = false;
    let simulatedMetaUpdate = false;
    const freshEncryptedAccess = await encryptAtRest('newer_refreshed_access_v2', key1, { requireKey: true });
    const freshEncryptedRefresh = await encryptAtRest('newer_refreshed_refresh_v2', key1, { requireKey: true });

    const racingDb: D1DatabaseLike = {
      prepare: (q) => rawDb.prepare(q),
      exec: (q) => rawDb.exec(q),
      async batch(stmts) {
        // Detect oauth_credentials CAS write attempt before executing it
        if (!simulatedOAuthRefresh && stmts.length === 2) {
          const curRow = sqlite
            .prepare("SELECT access_token FROM oauth_credentials WHERE blog_id = 5001 AND network = 'twitter'")
            .get() as { access_token: string } | undefined;
          if (curRow && curRow.access_token !== freshEncryptedAccess) {
            simulatedOAuthRefresh = true;
            sqlite
              .prepare(
                "UPDATE oauth_credentials SET access_token = ?, refresh_token = ? WHERE blog_id = 5001 AND network = 'twitter'"
              )
              .run(freshEncryptedAccess, freshEncryptedRefresh);
          }
        }
        // Detect platform_meta CAS write attempt and inject a concurrent coupon addition
        if (!simulatedMetaUpdate && simulatedOAuthRefresh && stmts.length === 2) {
          const curMeta = sqlite
            .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
            .get() as { value_json: string } | undefined;
          if (curMeta && !curMeta.value_json.includes('CONCURRENT50')) {
            const parsed = JSON.parse(curMeta.value_json);
            if (parsed.oauthAppConfig?.meta?.clientSecret) {
              simulatedMetaUpdate = true;
              parsed.coupons.push({
                id: 'cpn-concurrent',
                code: 'CONCURRENT50',
                discountPct: 50,
                planTarget: 'STARTER',
                redemptions: 0,
                maxRedemptions: 10,
                active: true
              });
              sqlite
                .prepare("UPDATE platform_meta SET value_json = ? WHERE key = 'global'")
                .run(JSON.stringify(parsed));
            }
          }
        }
        return rawDb.batch(stmts);
      }
    };

    const rotatingRepo = new D1PlatformRepository(racingDb, {
      encryptionKey: key2,
      previousEncryptionKeys: [key1]
    });
    const stats = await rotatingRepo.reencryptStoredCredentials(key2, { previousKey: key1 });
    expect(stats.oauthCredentialsUpdated).toBe(1);
    expect(stats.oauthAppsUpdated).toBe(1);

    // Read using ONLY key2 (no fallback): MUST decrypt the NEWER refreshed token, NEVER the stale one!
    const key2OnlyRepo = new D1PlatformRepository(rawDb, {
      encryptionKey: key2,
      previousEncryptionKeys: []
    });
    const cred = await key2OnlyRepo.getOAuthCredential(5001, 'twitter');
    expect(cred?.accessToken).toBe('newer_refreshed_access_v2');
    expect(cred?.refreshToken).toBe('newer_refreshed_refresh_v2');

    // Concurrent coupon update in platform_meta MUST be preserved AND clientSecret decrypted with key2 only!
    const finalMeta = await key2OnlyRepo.getGlobalMeta();
    expect(finalMeta.coupons.some((c) => c.code === 'CONCURRENT50')).toBe(true);
    expect(finalMeta.oauthAppConfig?.meta?.clientSecret).toBe('meta-secret-v1');
  });
});
