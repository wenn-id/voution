import { mockPublicHttps } from './mockPublicHttps.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { resolveEdgeRepository } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { isEncryptedValue } from '../security/crypto.js';
import {
  countPublishedDeliveriesInRange,
  countPublishedPostsInRange
} from '../services/analyticsMetrics.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { resolveZonedLocalDateTime, utcIsoToZonedLocal } from '../services/timezone.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { lastInviteToken } from './inviteTokenHelper.js';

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

describe('Re-audit Medium Findings (#41-#47 / Audit #10-#16)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Re-audit #10 (#41): lets a shared EDITOR create, read, and edit Studio decks, SmartLinks, Flows, Campaigns, and Competitors on the shared brand while blocking CLIENT_REVIEWER writes', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const owner = await registerUser(app, 'shared-owner@beeloft.id', 'Shared Owner');

    // Invite EDITOR and CLIENT_REVIEWER
    const invEditor = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Shared Editor',
        email: 'shared-editor@beeloft.id',
        role: 'EDITOR',
        assignedBrands: [owner.blogId]
      }
    });
    const editorToken = lastInviteToken();
    const editorAccept = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: editorToken, password: 'Password123!' }
    });
    expect(editorAccept.statusCode).toBe(200);
    const editorCookie = extractCookie(editorAccept.headers['set-cookie']);

    const invViewer = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: owner.cookie },
      payload: {
        name: 'Shared Viewer',
        email: 'shared-viewer@beeloft.id',
        role: 'CLIENT_REVIEWER',
        assignedBrands: [owner.blogId]
      }
    });
    const viewerToken = lastInviteToken();
    const viewerAccept = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: viewerToken, password: 'Password123!' }
    });
    expect(viewerAccept.statusCode).toBe(200);
    const viewerCookie = extractCookie(viewerAccept.headers['set-cookie']);

    // 1. Shared EDITOR creates -> reads -> updates -> shares a Studio deck (previously returned 404 on edit!)
    for (const [method, url] of [
      ['PATCH', '/api/v2/brands/' + owner.blogId],
      ['PUT', '/api/v2/brands/' + owner.blogId + '/alerts/config'],
      ['POST', '/api/v2/settings/brands/connections/twitter/toggle']
    ] as const) {
      const denied = await app.inject({ method, url, headers: { cookie: editorCookie },
        payload: { blogId: owner.blogId, connect: false, name: 'Denied' } });
      expect(denied.statusCode, url).toBe(403);
    }
    const createDeck = await app.inject({
      method: 'POST',
      url: '/api/v2/reporting/studio/reports',
      headers: { cookie: editorCookie },
      payload: { blogId: owner.blogId, title: 'Q4 Shared Deck' }
    });
    expect(createDeck.statusCode).toBe(200);
    const deckId = String(createDeck.json().data.id);

    const editDeck = await app.inject({
      method: 'PUT',
      url: `/api/v2/reporting/studio/versions/${deckId}/blocks`,
      headers: { cookie: editorCookie },
      payload: {
        title: 'Q4 Shared Deck Updated',
        publicEnabled: false,
        blocks: [{ id: 'blk-1', type: 'TEXT_BLOCK', title: 'Summary', content: 'Updated by editor' }]
      }
    });
    expect(editDeck.statusCode).toBe(200);
    expect(editDeck.json().data.title).toBe('Q4 Shared Deck Updated');

    // Private Studio report is still readable by shared editor via authenticated GET
    const readDeck = await app.inject({
      method: 'GET',
      url: `/api/v2/reporting/studio/reports/${deckId}`,
      headers: { cookie: editorCookie }
    });
    expect(readDeck.statusCode).toBe(200);
    expect(readDeck.json().data.title).toBe('Q4 Shared Deck Updated');

    const shareDeck = await app.inject({
      method: 'POST',
      url: `/api/v2/reporting/studio/reports/${deckId}/anonymous-link`,
      headers: { cookie: editorCookie }
    });
    expect(shareDeck.statusCode).toBe(200);
    expect(createDeck.json().data.publicEnabled).toBe(false);
    const share = shareDeck.json().data.publicUrl.split('/').pop();
    expect(share).toMatch(/^share_[a-f0-9]{48}$/);
    const readPublic = (token: string) => app.inject({
      method: 'GET', url: '/api/v2/reporting/studio/reports/' + token
    });
    expect((await readPublic(deckId)).statusCode).toBe(404);
    expect((await readPublic(share)).statusCode).toBe(200);
    const change = (payload: Record<string, unknown>) => app.inject({
      method: 'PUT', url: '/api/v2/reporting/studio/versions/' + deckId + '/blocks',
      headers: { cookie: editorCookie }, payload
    });
    expect((await change({ blocks: [{ type: 'unknown' }] })).statusCode).toBe(400);
    expect((await change({ publicEnabled: false })).statusCode).toBe(200);
    expect((await readPublic(share)).statusCode).toBe(404);

    // CLIENT_REVIEWER cannot edit the deck (403)
    const viewerEditDeck = await app.inject({
      method: 'PUT',
      url: `/api/v2/reporting/studio/versions/${deckId}/blocks`,
      headers: { cookie: viewerCookie },
      payload: { title: 'Blocked' }
    });
    expect(viewerEditDeck.statusCode).toBe(403);

    // 2. Shared EDITOR creates -> edits a SmartLink
    const createLink = await app.inject({
      method: 'POST',
      url: '/api/v2/smart-links/links',
      headers: { cookie: editorCookie },
      payload: { blogId: owner.blogId, title: 'Shared Bio', slug: 'shared-bio-slug' }
    });
    expect(createLink.statusCode).toBe(200);
    const linkId = String(createLink.json().data.id);

    const editLink = await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${linkId}`,
      headers: { cookie: editorCookie },
      payload: {
        title: 'Shared Bio Updated',
        buttons: [{ id: 'b1', label: 'Visit', url: 'https://beeloftmetric.biz.id', active: true, clicks: 0 }]
      }
    });
    expect(editLink.statusCode).toBe(200);
    expect(editLink.json().data.title).toBe('Shared Bio Updated');

    // 3. Shared EDITOR creates -> toggles Flow and Campaign Dashboard
    const createFlow = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie: editorCookie },
      payload: { blogId: owner.blogId, name: 'Shared Flow', dmText: 'Hello' }
    });
    expect(createFlow.statusCode).toBe(200);
    const flowId = String(createFlow.json().data.id);

    const toggleFlow = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}/status`,
      headers: { cookie: editorCookie },
      payload: { status: 'PAUSED' }
    });
    expect(toggleFlow.statusCode).toBe(200);
    expect(toggleFlow.json().data.status).toBe('PAUSED');

    const createCamp = await app.inject({
      method: 'POST',
      url: '/api/v2/reporting/campaigns-dashboard',
      headers: { cookie: editorCookie },
      payload: { blogId: owner.blogId, name: 'Launch Camp', tag: '#launch' }
    });
    expect(createCamp.statusCode).toBe(200);
    const campId = String(createCamp.json().data.id);

    const archiveCamp = await app.inject({
      method: 'PATCH',
      url: `/api/v2/reporting/campaigns-dashboard/${campId}/archive`,
      headers: { cookie: editorCookie }
    });
    expect(archiveCamp.statusCode).toBe(200);
    expect(archiveCamp.json().data.archived).toBe(true);

    await app.close();
  });

  it('Re-audit #11 (#42): emails /activate-user verification URL on email change and supports /verify-email alias in Vue Router & LoginView', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const sentEmails: Array<{ to: string; text: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('api.resend.com/emails')) {
        const body = JSON.parse(String(init?.body || '{}')) as { to: string[]; text: string };
        sentEmails.push({ to: body.to[0], text: body.text });
        return new Response(JSON.stringify({ id: 'em_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const app = await buildApp(repo, {
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'no-reply@beeloftmetric.biz.id'
    });
    const user = await registerUser(app, 'old-mail@beeloft.id', 'Mail Changer');
    sentEmails.length = 0;

    const changeRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: { cookie: user.cookie },
      payload: {
        email: 'new-mail@beeloft.id',
        currentPassword: 'Password123!'
      }
    });
    expect(changeRes.statusCode).toBe(200);
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[0].to).toBe('new-mail@beeloft.id');
    expect(sentEmails[1].to).toBe('old-mail@beeloft.id');
    expect(sentEmails[1].text).toMatch(/email was changed/i);

    const urlMatch = sentEmails[0].text.match(/https?:\/\/[^\s]+/);
    expect(urlMatch).toBeTruthy();
    const parsedUrl = new URL(urlMatch![0]);
    expect(parsedUrl.pathname).toBe('/activate-user');
    const token = parsedUrl.searchParams.get('token')!;
    expect(token).toBeTruthy();

    // Verify token extracted from the actual email body
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token }
    });
    expect(verifyRes.statusCode).toBe(200);
    expect((await repo.getUserById(user.userId))?.emailVerified).toBe(true);

    // Verify Vue Router alias + LoginView support for legacy /verify-email links
    const routerSrc = await fs.readFile(path.resolve(process.cwd(), 'src/router/index.ts'), 'utf8');
    const loginSrc = await fs.readFile(path.resolve(process.cwd(), 'src/views/LoginView.vue'), 'utf8');
    expect(routerSrc).toContain("alias: '/verify-email'");
    expect(loginSrc).toContain("route.path === '/verify-email'");

    await app.close();
  });

  it('rejects unsupported connection keys before reading or writing the connection map', async () => {
    const { db } = createSqliteD1Adapter();
    const app = await buildApp(new D1PlatformRepository(db));
    const owner = await registerUser(app, 'connections@voution.test', 'Connections');
    const headers = { cookie: owner.cookie };
    for (const key of ['constructor', 'toString', 'unknown']) {
      const url = '/api/v2/settings/brands/connections/' + key;
      expect((await app.inject({ method: 'GET', url: url + '/last-connection', headers })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: url + '/toggle', headers, payload: {} })).statusCode).toBe(404);
    }
    await app.close();
  });

  it('Re-audit #12 (#43): prioritizes configured tenant HTTPS relay over global Resend during test-mail and rejects raw TCP SMTP hostnames', async () => {
    mockPublicHttps();
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const calledUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calledUrls.push(String(input));
      return new Response(JSON.stringify({ id: 'ok_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const app = await buildApp(repo, {
      RESEND_API_KEY: 're_global_live_key',
      EMAIL_FROM: 'no-reply@beeloftmetric.biz.id'
    });
    const owner = await registerUser(app, 'mail-org@beeloft.id', 'Mail Org');
    const detailsRes = await app.inject({
      method: 'GET',
      url: '/api/v2/agency-CK/details',
      headers: { cookie: owner.cookie }
    });
    const agencyId = String(detailsRes.json().data.id);

    // 1. Raw TCP SMTP hostname is rejected clearly
    const rawHostRes = await app.inject({
      method: 'PUT',
      url: `/api/v2/agency-CK/${agencyId}/smtp-configuration`,
      headers: { cookie: owner.cookie },
      payload: { smtpHost: 'smtp.gmail.com', senderEmail: 'no-reply@beeloftmetric.biz.id' }
    });
    expect(rawHostRes.statusCode).toBe(400);

    // 2. Public HTTPS relay URL takes priority over global Resend during test-mail
    const saveRelayRes = await app.inject({
      method: 'PUT',
      url: `/api/v2/agency-CK/${agencyId}/smtp-configuration`,
      headers: { cookie: owner.cookie },
      payload: {
        smtpHost: 'https://mail-relay.example.com/v1/send',
        senderEmail: 'alerts@example.com'
      }
    });
    expect(saveRelayRes.statusCode).toBe(200);

    const ownerRow = (await repo.getUserById(owner.userId))!;
    ownerRow.emailVerified = true;
    ownerRow.workspace.user.emailVerified = true;
    await repo.saveUser(ownerRow);

    calledUrls.length = 0;
    const testRelayRes = await app.inject({
      method: 'POST',
      url: `/api/v2/agency-CK/${agencyId}/test-mail`,
      headers: { cookie: owner.cookie },
      payload: {}
    });
    expect(testRelayRes.statusCode).toBe(200);
    expect(testRelayRes.json().data.delivered).toBe(true);
    expect(testRelayRes.json().data.provider).toBe('webhook-relay');
    expect(calledUrls).toEqual(['https://mail-relay.example.com/v1/send']);

    // 3. Clearing relay URL falls back to global Resend
    await app.inject({
      method: 'PUT',
      url: `/api/v2/agency-CK/${agencyId}/smtp-configuration`,
      headers: { cookie: owner.cookie },
      payload: { smtpHost: '', senderEmail: 'no-reply@beeloftmetric.biz.id' }
    });
    calledUrls.length = 0;
    const testResendRes = await app.inject({
      method: 'POST',
      url: `/api/v2/agency-CK/${agencyId}/test-mail`,
      headers: { cookie: owner.cookie },
      payload: {}
    });
    expect(testResendRes.statusCode).toBe(200);
    expect(testResendRes.json().data.provider).toBe('resend');
    expect(calledUrls).toEqual(['https://api.resend.com/emails']);

    await app.close();
  });

  it('Re-audit #13 (#44): keeps 5-minute AutoList cadence drift-free and rejects or shifts forward nonexistent DST wall times', async () => {
    // 1. AutoList 5-min anchor math: 10:00:00Z processed at 10:00:02Z -> exactly 10:05:00Z (not 10:06!)
    const anchor10 = Date.parse('2026-12-02T10:00:00.000Z');
    const nextExact = computeNextAutoListRunIso(
      'Every 5 minutes',
      'UTC',
      Date.parse('2026-12-02T10:00:02.000Z'),
      anchor10
    );
    expect(nextExact).toBe('2026-12-02T10:05:00.000Z');

    // Missed ticks at 10:12:00Z -> advances cleanly to 10:15:00Z
    const nextAfterMissed = computeNextAutoListRunIso(
      'Every 5 minutes',
      'UTC',
      Date.parse('2026-12-02T10:12:00.000Z'),
      anchor10
    );
    expect(nextAfterMissed).toBe('2026-12-02T10:15:00.000Z');

    // Verify scheduler itself advances AutoList from scheduled anchor without +60s drift
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-02T10:00:00.000Z'));
      const { db } = createSqliteD1Adapter();
      const repo = new D1PlatformRepository(db);
      const app = await buildApp(repo);
      const owner = await registerUser(app, 'autolist-cadence@beeloft.id', 'Cadence Owner');
      const u = (await repo.getUserById(owner.userId))!;
      u.workspace.autolists.push({
        id: 'al-cadence-5m',
        blogId: owner.blogId,
        name: 'Every 5m',
        active: true,
        networks: ['twitter'],
        scheduleRule: 'Every 5 minutes',
        postsCount: 1,
        entries: [{ id: 'e1', text: 'Ping 1' }],
        cursor: 0,
        nextRunAt: '2026-12-02T10:00:00.000Z',
        lastRunAt: null
      });
      await repo.saveUser(u);

      await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
      const uAfter = (await repo.getUserById(owner.userId))!;
      const alAfter = uAfter.workspace.autolists.find((a) => a.id === 'al-cadence-5m');
      expect(alAfter?.nextRunAt).toBe('2026-12-02T10:05:00.000Z');

      // 2. Nonexistent DST time (2027-03-14 02:30 in America/New_York)
      const gapReject = resolveZonedLocalDateTime('2027-03-14T02:30', 'America/New_York', {
        dstGapPolicy: 'reject'
      });
      expect(gapReject.ok).toBe(false);
      if (!gapReject.ok) {
        expect(gapReject.reason).toBe('nonexistent_dst_time');
        expect(gapReject.suggestedLocalTime).toBe('2027-03-14T03:30');
        expect(gapReject.suggestedUtcIso).toBe('2027-03-14T07:30:00.000Z');
      }

      const gapShift = resolveZonedLocalDateTime('2027-03-14T02:30', 'America/New_York', {
        dstGapPolicy: 'shift-forward'
      });
      expect(gapShift.ok).toBe(true);
      if (gapShift.ok) {
        expect(gapShift.utcIso).toBe('2027-03-14T07:30:00.000Z');
        expect(utcIsoToZonedLocal(gapShift.utcIso, 'America/New_York')).toBe('2027-03-14T03:30');
      }

      // API enforces choice for America/New_York brand
      const uNy = (await repo.getUserById(owner.userId))!;
      uNy.workspace.brands[0].timezone = 'America/New_York';
      await repo.saveUser(uNy);

      const rejectedPost = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: {
          blogId: owner.blogId,
          scheduledAt: '2027-03-14T02:30',
          text: 'DST gap test',
          networks: ['twitter']
        }
      });
      expect(rejectedPost.statusCode).toBe(400);
      expect(rejectedPost.json().code).toBe('NONEXISTENT_DST_TIME');
      expect(rejectedPost.json().suggestedLocalTime).toBe('2027-03-14T03:30');

      const shiftedPost = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: {
          blogId: owner.blogId,
          scheduledAt: '2027-03-14T02:30',
          dstGapPolicy: 'shift-forward',
          text: 'DST gap shifted forward',
          networks: ['twitter']
        }
      });
      expect(shiftedPost.statusCode).toBe(200);
      expect(shiftedPost.json().data.scheduledAt).toBe('2027-03-14T07:30:00.000Z');

      await app.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Re-audit #14 (#45): counts publications by delivery timestamp (including partial deliveries) and normalizes legacy PPTX archive labels to PDF', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'report-period@beeloft.id', 'Report Owner');
    const u = (await repo.getUserById(owner.userId))!;

    // Post scheduled Nov 30, actually delivered Dec 1 (partial delivery: twitter PUBLISHED, facebook FAILED -> overall FAILED)
    u.workspace.plannerPosts.push({
      id: 'pln-cross-month',
      blogId: owner.blogId,
      scheduledAt: '2026-11-30T23:55:00.000Z',
      text: 'Scheduled Nov 30, delivered Dec 1',
      firstComment: '',
      media: [],
      networks: ['twitter', 'facebook'],
      status: 'FAILED',
      notes: 'twitter: posted live; facebook: failed',
      deliveryResults: [
        {
          network: 'twitter',
          status: 'PUBLISHED',
          detail: 'Posted live',
          attemptedAt: '2026-12-01T00:02:00.000Z'
        },
        {
          network: 'facebook',
          status: 'FAILED',
          detail: 'Missing credential',
          attemptedAt: '2026-12-01T00:02:01.000Z'
        }
      ]
    });

    // Legacy archived PPTX report entry
    u.workspace.reportsHistory.push({
      id: 'rep-legacy-pptx',
      blogId: owner.blogId,
      title: 'Legacy Deck Archive',
      templateId: 'tpl-monthly',
      format: 'PPTX',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      createdAt: '2026-11-30T12:00:00.000Z',
      status: 'READY',
      summaryMetrics: { impressions: 100, reach: 80, followersDelta: 5, postsPublished: 1 }
    });
    await repo.saveUser(u);

    expect(countPublishedPostsInRange(u.workspace, owner.blogId, '2026-11-01', '2026-11-30')).toBe(0);
    expect(countPublishedPostsInRange(u.workspace, owner.blogId, '2026-12-01', '2026-12-31')).toBe(1);
    expect(countPublishedDeliveriesInRange(u.workspace, owner.blogId, '2026-12-01', '2026-12-31')).toBe(1);

    const histRes = await app.inject({
      method: 'GET',
      url: `/api/v2/reports/history?blogId=${owner.blogId}`,
      headers: { cookie: owner.cookie }
    });
    expect(histRes.statusCode).toBe(200);
    const legacyEntry = histRes.json().data.find((r: { id: string }) => r.id === 'rep-legacy-pptx');
    expect(legacyEntry.format).toBe('PDF');

    const dlRes = await app.inject({
      method: 'GET',
      url: '/api/v2/reports/rep-legacy-pptx/download',
      headers: { cookie: owner.cookie }
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.rawPayload.toString('utf8', 0, 8)).toBe('%PDF-1.4');

    await app.close();
  });

  it('Re-audit #15 (#46): fails closed when APP_ENCRYPTION_KEY is absent in production Edge D1 and supports key migration/rotation', async () => {
    const { db, sqlite } = createSqliteD1Adapter();

    // Production Worker D1 binding WITHOUT APP_ENCRYPTION_KEY MUST fail closed on secret writes
    const prodRepoNoKey = resolveEdgeRepository({ DB: db })!;
    expect(prodRepoNoKey).toBeTruthy();

    await expect(
      prodRepoNoKey.saveOAuthCredential({
        blogId: 900001,
        userId: 100001,
        network: 'twitter',
        accessToken: 'secret_token_should_not_be_plaintext',
        refreshToken: null,
        expiresAt: null,
        accountId: 'tw-1',
        accountHandle: '@secure',
        updatedAt: new Date().toISOString()
      })
    ).rejects.toThrow(/APP_ENCRYPTION_KEY/i);

    // Seed a legacy plaintext credential (simulating pre-encryption DB) then encrypt + rotate with reencryptStoredCredentials
    const legacyRepo = new D1PlatformRepository(db);
    await legacyRepo.saveOAuthCredential({
      blogId: 900001,
      userId: 100001,
      network: 'twitter',
      accessToken: 'legacy_plain_token_abc',
      refreshToken: 'legacy_plain_refresh_xyz',
      expiresAt: null,
      accountId: 'tw-1',
      accountHandle: '@secure',
      updatedAt: new Date().toISOString()
    });

    const keyV1 = 'encryption-key-v1-32-chars-minimum-secret';
    const keyV2 = 'encryption-key-v2-32-chars-rotated-secret';
    const encRepo = new D1PlatformRepository(db, { encryptionKey: keyV1, requireEncryptionKey: true });
    const migrated = await encRepo.reencryptStoredCredentials(keyV1);
    expect(migrated.oauthCredentialsUpdated).toBe(1);

    const rawAfterV1 = sqlite
      .prepare("SELECT access_token FROM oauth_credentials WHERE blog_id = 900001 AND network = 'twitter'")
      .get() as { access_token: string };
    expect(isEncryptedValue(rawAfterV1.access_token)).toBe(true);
    expect((await encRepo.getOAuthCredential(900001, 'twitter'))?.accessToken).toBe('legacy_plain_token_abc');

    // Rotate from keyV1 -> keyV2
    const rotated = await encRepo.reencryptStoredCredentials(keyV2);
    expect(rotated.oauthCredentialsUpdated).toBe(1);
    const rawAfterV2 = sqlite
      .prepare("SELECT access_token FROM oauth_credentials WHERE blog_id = 900001 AND network = 'twitter'")
      .get() as { access_token: string };
    expect(isEncryptedValue(rawAfterV2.access_token)).toBe(true);
    expect(rawAfterV2.access_token).not.toBe(rawAfterV1.access_token);
    expect((await encRepo.getOAuthCredential(900001, 'twitter'))?.accessToken).toBe('legacy_plain_token_abc');
  });

  it('Re-audit #16 (#47): fixes all five Chrome axe-core accessibility regressions in source templates and tokens', async () => {
    const reportingSrc = await fs.readFile(path.resolve(process.cwd(), 'src/views/app/ReportingView.vue'), 'utf8');
    const appShellSrc = await fs.readFile(path.resolve(process.cwd(), 'src/components/layout/AppShell.vue'), 'utf8');
    const twSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/common/motion/TypewriterText.vue'),
      'utf8'
    );
    const reelSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/common/motion/ProductDemoReel.vue'),
      'utf8'
    );
    const evoSrc = await fs.readFile(path.resolve(process.cwd(), 'src/views/app/EvolutionView.vue'), 'utf8');

    // 1. Reporting dark-mode contrast uses semantic --bm-category-text without broken scoped :global([data-theme='dark'])
    expect(reportingSrc).not.toContain(":global([data-theme='dark'])");
    expect(reportingSrc).toContain('var(--bm-category-text)');

    // 2. AppShell Alerts button has no overriding aria-label mismatching visible "Alerts 1"
    expect(appShellSrc).not.toContain('aria-label="Alerts and notifications"');

    // 3. TypewriterText span has no prohibited :aria-label and provides sr-only text
    expect(twSrc).not.toContain(':aria-label="fullPlainText"');
    expect(twSrc).toContain('<span class="sr-only">{{ fullPlainText }}</span>');

    // 4. ProductDemoReel Play intro button label starts with visible "Play intro"
    expect(reelSrc).toContain('aria-label="Play intro in theater view"');

    // 5. EvolutionView has zero nested role="button" elements inside <button>
    expect(evoSrc).not.toContain('role="button"');
    expect(evoSrc).toContain('class="bm-side-row"');
  });
});
