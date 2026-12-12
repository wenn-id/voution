import { vi } from 'vitest';
import * as httpsTransport from '../security/publicHttps.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  lastVerificationToken,
  verifyAndIssueTestApiToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { NodeFilePlatformRepository } from '../storage/nodeFileRepository.js';
import { generateCurrentTotpCode, hmacSha256Hex, sha512Hex } from '../security/crypto.js';
import workerEntry from '../../worker/index.js';
import { lastInviteToken } from './inviteTokenHelper.js';

const TEST_BOOTSTRAP_TOKEN = 'bm_test_bootstrap_secret_token_2026_x9k2';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

async function provisionVerifiedAdmin(
  app: Awaited<ReturnType<typeof buildApp>>,
  repo: NodeFilePlatformRepository,
  creds: { name: string; email: string; password: string }
): Promise<{ cookie: string; primaryBlogId: number; userId: number }> {
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: creds
  });
  expect(reg.statusCode).toBe(200);
  const cookie = extractCookieHeader(reg.headers['set-cookie']);
  const primaryBlogId = reg.json().primaryBlogId as number;
  const userId = reg.json().user.userId as number;

  const stored = await repo.getUserByEmail(creds.email);
  expect(stored?.verificationToken).toBeTruthy();

  const ver = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/verify-email',
    payload: { token: lastVerificationToken(creds.email) }
  });
  expect(ver.statusCode).toBe(200);

  const boot = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/bootstrap-admin',
    headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
    payload: { email: creds.email }
  });
  expect(boot.statusCode).toBe(200);

  return { cookie, primaryBlogId, userId };
}

describe('BeeloftMetric Production Multi-Tenant API, Security, Real-Time & Billing', { timeout: 15000 }, () => {
  let tmpDir: string;
  let dbFile: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beeloft-prod-'));
    dbFile = path.join(tmpDir, 'platform-db.json');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('enforces 401 on unauthenticated workspace endpoints, blocks public admin signup, and isolates multi-tenant accounts + RBAC', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const hc = await app.inject({ method: 'GET', url: '/api/admin/healthcheck' });
    expect(hc.statusCode).toBe(200);
    expect(hc.json()).toBe(true);

    const unauth = await app.inject({ method: 'GET', url: '/api/admin/userstatus' });
    expect(unauth.statusCode).toBe(401);

    // Concurrent first public signups on an empty DB must BOTH receive standard unverified USER accounts
    const [regAdmin, regUser] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        payload: { name: 'Founder Admin', email: 'founder@beeloftmetric.biz.id', password: 'StrongPassword123' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        payload: { name: 'Client Studio', email: 'client@agency.id', password: 'ClientPassword123' }
      })
    ]);
    expect(regAdmin.statusCode).toBe(200);
    expect(regUser.statusCode).toBe(200);

    const adminCookie = extractCookieHeader(regAdmin.headers['set-cookie']);
    expect(adminCookie).toContain('_bm_session=');
    const adminBlogId = regAdmin.json().primaryBlogId as number;
    const userCookie = extractCookieHeader(regUser.headers['set-cookie']);
    const userBlogId = regUser.json().primaryBlogId as number;
    const clientUserId = regUser.json().user.userId as number;
    expect(userBlogId).not.toBe(adminBlogId);

    // Before bootstrap, even the first account is a standard USER and gets 403 on Backoffice
    const preBootStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: adminCookie }
    });
    expect(preBootStatus.statusCode).toBe(200);
    expect(preBootStatus.json().role).toBe('USER');
    expect(preBootStatus.json().emailVerified).toBe(false);
    expect(preBootStatus.json().plan).toBe('ADVANCED');
    expect(preBootStatus.json().trialActive).toBe(true);

    const preBootBo = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: adminCookie }
    });
    expect(preBootBo.statusCode).toBe(403);

    // Bootstrap rejects wrong token (403) and rejects unverified email (400)
    const badBootToken = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/bootstrap-admin',
      headers: { 'x-bootstrap-token': 'wrong-token-value-1234567890' },
      payload: { email: 'founder@beeloftmetric.biz.id' }
    });
    expect(badBootToken.statusCode).toBe(403);

    const unverifiedBoot = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/bootstrap-admin',
      headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
      payload: { email: 'founder@beeloftmetric.biz.id' }
    });
    expect(unverifiedBoot.statusCode).toBe(400);

    // Verify email ownership, then bootstrap initial ADMIN via out-of-band token
    const storedFounder = await repo.getUserByEmail('founder@beeloftmetric.biz.id');
    expect(storedFounder?.verificationToken).toBeTruthy();
    const verFounder = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: lastVerificationToken('founder@beeloftmetric.biz.id') }
    });
    expect(verFounder.statusCode).toBe(200);

    const bootOk = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/bootstrap-admin',
      headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
      payload: { email: 'founder@beeloftmetric.biz.id' }
    });
    expect(bootOk.statusCode).toBe(200);
    expect(bootOk.json().user.role).toBe('ADMIN');

    // Second bootstrap attempt is permanently rejected with 409 once an admin exists
    const bootReplay = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/bootstrap-admin',
      headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
      payload: { email: 'client@agency.id' }
    });
    expect(bootReplay.statusCode).toBe(409);

    const adminStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: adminCookie }
    });
    expect(adminStatus.statusCode).toBe(200);
    expect(adminStatus.json().role).toBe('ADMIN');
    expect(adminStatus.json().plan).toBe('ENTERPRISE_CUSTOM');
    expect(adminStatus.json().emailVerified).toBe(true);
    expect(adminStatus.json().brandLimit).toBe(999999);
    expect(adminStatus.json().validUntil).toBe('2099-12-31T23:59:59.000Z');
    expect(adminStatus.json().trialActive).toBe(false);

    const adminLimits = await app.inject({
      method: 'GET',
      url: '/api/v2/reporting/studio/plan-limits',
      headers: { cookie: adminCookie }
    });
    expect(adminLimits.statusCode).toBe(200);
    expect(adminLimits.json().data.maxStudioReports).toBe(999999);

    const userStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: userCookie }
    });
    expect(userStatus.statusCode).toBe(200);
    expect(userStatus.json().plan).toBe('ADVANCED');
    expect(userStatus.json().trialActive).toBe(true);
    expect(userStatus.json().trialDays).toBe(14);
    expect(userStatus.json().trialDaysRemaining).toBe(14);
    expect(userStatus.json().brandLimit).toBe(8);
    expect(userStatus.json().role).toBe('USER');
    expect(userStatus.json().brands).toHaveLength(1);
    expect(userStatus.json().brands[0].isSample).toBe(false);

    // Non-admin user gets 403 on Backoffice
    const forbiddenBo = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: userCookie }
    });
    expect(forbiddenBo.statusCode).toBe(403);

    // Admin cannot promote an unverified account to ADMIN in Backoffice
    const unverifiedPromote = await app.inject({
      method: 'PATCH',
      url: `/api/v2/backoffice/users/${clientUserId}`,
      headers: { cookie: adminCookie },
      payload: { role: 'ADMIN' }
    });
    expect(unverifiedPromote.statusCode).toBe(400);

    // Admin user accesses Backoffice cleanly
    const okBo = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: adminCookie }
    });
    expect(okBo.statusCode).toBe(200);
    expect(okBo.json().data.usersList).toHaveLength(2);

    await app.close();
  });

  it('verifies RFC 6238 TOTP 2FA challenge on login and X-Mc-Auth API token access', async () => {
    const app = await buildApp(new NodeFilePlatformRepository(dbFile));

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Security Ops', email: 'sec@beeloftmetric.biz.id', password: 'SecPassword99!' }
    });
    const sessionCookie = extractCookieHeader(reg.headers['set-cookie']);

    // SEC-11 & SEC-16: Verify email and rotate once to obtain plaintext token; GET /tokens/current never exposes it
    const apiToken = await verifyAndIssueTestApiToken({
      app,
      cookie: sessionCookie,
      email: 'sec@beeloftmetric.biz.id',
      password: 'SecPassword99!'
    });
    expect(apiToken).toMatch(/^bm_live_/);
    const tokRes = await app.inject({
      method: 'GET',
      url: '/api/v2/settings/users/tokens/current',
      headers: { cookie: sessionCookie }
    });
    expect(tokRes.statusCode).toBe(200);
    expect(tokRes.json().data.token).toBeNull();
    expect(tokRes.json().data.hasToken).toBe(true);

    // Authenticate with X-Mc-Auth header without cookies
    const viaToken = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { 'x-mc-auth': apiToken }
    });
    expect(viaToken.statusCode).toBe(200);
    expect(viaToken.json().email).toBe('sec@beeloftmetric.biz.id');

    // Setup & enable RFC 6238 TOTP 2FA
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: { cookie: sessionCookie }
    });
    const secret = setup.json().data.secret as string;
    const liveCode = await generateCurrentTotpCode(secret);

    const enable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: sessionCookie },
      payload: { code: liveCode }
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().data.totpEnabled).toBe(true);

    // Login without totpCode prompts requiresTwoFactor
    const step1 = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'sec@beeloftmetric.biz.id', password: 'SecPassword99!' }
    });
    expect(step1.statusCode).toBe(200);
    expect(step1.json().requiresTwoFactor).toBe(true);

    // Login with valid totpCode succeeds
    const step2 = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'sec@beeloftmetric.biz.id', password: 'SecPassword99!', totpCode: liveCode }
    });
    expect(step2.statusCode).toBe(200);
    expect(step2.json().ok).toBe(true);

    await app.close();
  });

  it('streams real-time tracker.js beacons, Cloudflare geolocation, R2/DB media uploads, and public SmartLinks', async () => {
    const app = await buildApp(new NodeFilePlatformRepository(dbFile));

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Growth Team', email: 'growth@beeloftmetric.biz.id', password: 'GrowthPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const blogId = reg.json().primaryBlogId as number;

    // Fetch tracker.js script
    const scriptRes = await app.inject({ method: 'GET', url: '/tracker.js' });
    expect(scriptRes.statusCode).toBe(200);
    expect(scriptRes.body).toContain('/s/collect');

    // Inspect trackingKey & send external website beacon with Cloudflare country header
    const connRes = await app.inject({
      method: 'GET',
      url: `/api/v2/settings/brands/connections?blogId=${blogId}`,
      headers: { cookie }
    });
    const trackingKey = connRes.json().trackingKey as string;
    expect(trackingKey).toMatch(/^bm_trk_/);

    const collect = await app.inject({
      method: 'POST',
      url: '/s/collect',
      headers: { 'cf-ipcountry': 'ID' },
      payload: {
        trackingKey,
        visitorId: 'vis-jakarta-1',
        sessionId: 'ses-jakarta-1',
        eventType: 'pageview',
        eventName: 'page_view',
        path: '/produk-baru',
        utmSource: 'instagram'
      }
    });
    expect(collect.statusCode).toBe(200);

    const rt = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/realtime?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(rt.statusCode).toBe(200);
    expect(rt.json().data.connected).toBe(true);
    expect(rt.json().data.activeVisitors).toBe(1);
    expect(rt.json().data.countries[0].code).toBe('ID');
    expect(rt.json().data.countries[0].country).toBe('Indonesia');

    // Upload real PNG image & retrieve binary bytes
    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie },
      payload: {
        blogId,
        filename: 'banner.png',
        mimeType: 'image/png',
        dataBase64: tinyPngB64
      }
    });
    expect(up.statusCode).toBe(200);
    const mediaId = up.json().data.id as string;

    const getMedia = await app.inject({ method: 'GET', url: `/api/v2/media/${mediaId}` });
    expect(getMedia.statusCode).toBe(200);
    expect(getMedia.headers['content-type']).toBe('image/png');
    expect(getMedia.rawPayload.length).toBeGreaterThan(20);

    // Create public SmartLink and verify unauthenticated visitor views & clicks
    const createdSl = await app.inject({
      method: 'POST',
      url: '/api/v2/smart-links/links',
      headers: { cookie },
      payload: { blogId, title: 'Beeloft Bio', slug: 'beeloft-live' }
    });
    expect(createdSl.statusCode).toBe(200);
    const slId = createdSl.json().data.id as string;

    await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${slId}`,
      headers: { cookie },
      payload: {
        buttons: [{ id: 'btn-1', label: 'Shop Now', url: 'https://beeloftmetric.biz.id/pricing', active: true, clicks: 0 }]
      }
    });

    const pubGet = await app.inject({ method: 'GET', url: '/api/v2/public/smart-links/beeloft-live' });
    expect(pubGet.statusCode).toBe(200);
    expect(pubGet.json().data.views).toBe(1);

    const pubClick = await app.inject({
      method: 'POST',
      url: '/api/v2/public/smart-links/beeloft-live/click',
      payload: { buttonId: 'btn-1' }
    });
    expect(pubClick.statusCode).toBe(200);
    expect(pubClick.json().clicks).toBe(1);

    await app.close();
  });

  it('executes signed Comment-to-DM webhook flows, Cron due post scheduler, and signed Midtrans plan upgrades', async () => {
    const midtransKey = 'SB-Mid-server-testkey123';
    const metaSecret = 'meta-webhook-secret-xyz';
    const app = await buildApp(new NodeFilePlatformRepository(dbFile), {
      MIDTRANS_SERVER_KEY: midtransKey,
      META_APP_SECRET: metaSecret
    });

    // Admin first so second user gets FREE plan
    await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Root', email: 'root@beeloftmetric.biz.id', password: 'RootPassword123' }
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Merchant ID', email: 'merchant@toko.id', password: 'MerchantPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const blogId = reg.json().primaryBlogId as number;

    // During active 7-day Starter trial, user CAN create additional brands (up to 5)
    const trialSecondBrand = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie },
      payload: { name: 'Trial Brand Two' }
    });
    expect(trialSecondBrand.statusCode).toBe(200);

    // Simulate 7-day trial expiration (fast-forwarding trialEndsAt into the past)
    const expRepo = new NodeFilePlatformRepository(dbFile);
    const expiringUser = await expRepo.getUserByEmail('merchant@toko.id');
    expect(expiringUser).not.toBeNull();
    expiringUser!.workspace.user.trialEndsAt = new Date(Date.now() - 60_000).toISOString();
    await expRepo.saveUser(expiringUser!);

    await app.close();
    const appExpired = await buildApp(new NodeFilePlatformRepository(dbFile), {
      MIDTRANS_SERVER_KEY: midtransKey,
      META_APP_SECRET: metaSecret
    });

    // Next request automatically downgrades expired 7-day trial to FREE plan (limit 1)
    const statusAfterExpiry = await appExpired.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie }
    });
    expect(statusAfterExpiry.statusCode).toBe(200);
    expect(statusAfterExpiry.json().plan).toBe('FREE');
    expect(statusAfterExpiry.json().trialActive).toBe(false);
    expect(statusAfterExpiry.json().trialDaysRemaining).toBe(0);

    // Expired trial (now FREE) blocks adding another brand
    const blockedBrand = await appExpired.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie },
      payload: { name: 'Blocked Post-Trial Brand' }
    });
    expect(blockedBrand.statusCode).toBe(403);

    // Create Comment-to-DM flow & trigger via webhook
    await appExpired.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Catalog DM Flow',
        network: 'instagram',
        commentTrigger: 'withKeywords',
        keywords: ['KATALOG'],
        dmText: 'Ini link katalog lengkap kami:',
        buttonUrl: 'https://beeloftmetric.biz.id/bio/katalog'
      }
    });

    const whPayload = JSON.stringify({
      blogId,
      channelType: 'COMMENT',
      contactName: 'Siti',
      contactHandle: '@siti_id',
      text: 'Kak minta info KATALOG terbaru ya'
    });
    const badWh = await appExpired.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json' },
      payload: whPayload
    });
    expect(badWh.statusCode).toBe(401);

    const whSig = await hmacSha256Hex(metaSecret, whPayload);
    const wh = await appExpired.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${whSig}`
      },
      payload: whPayload
    });
    expect(wh.statusCode).toBe(200);
    expect(wh.json().triggeredFlows).toBe(1);

    // Schedule a post in the past on an unconnected network -> scheduler MUST record FAILED (not fake PUBLISHED)
    const pastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await appExpired.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie },
      payload: {
        blogId,
        scheduledAt: pastIso,
        text: 'Promo akhir pekan resmi dibuka.',
        networks: ['instagram']
      }
    });

    const cronRes = await appExpired.inject({
      method: 'POST',
      url: '/api/v2/planner/run-scheduler',
      headers: { cookie }
    });
    expect(cronRes.statusCode).toBe(200);
    expect(cronRes.json().data.publishedCount).toBe(0);
    expect(cronRes.json().data.failedCount).toBe(1);

    await appExpired.close();

    // Simulate signed Midtrans settlement webhook upgrading user to paid ADVANCED (Growth: 8 brands)
    const repo = new NodeFilePlatformRepository(dbFile);
    const userRow = await repo.getUserByEmail('merchant@toko.id');
    expect(userRow).not.toBeNull();
    const orderId = `BM-${userRow!.userId}-99999`;
    await repo.savePaymentOrder({
      orderId,
      userId: userRow!.userId,
      plan: 'ADVANCED',
      amountIdr: 199000,
      amountUsd: 19,
      provider: 'midtrans',
      providerRef: 'snap-tok',
      checkoutUrl: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/test',
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });

    // Rebuild app to reload disk state and verify Midtrans SHA-512 webhook
    const app2 = await buildApp(new NodeFilePlatformRepository(dbFile), {
      MIDTRANS_SERVER_KEY: midtransKey
    });
    const sig = await sha512Hex(`${orderId}200199000.00${midtransKey}`);
    const payWh = await app2.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/midtrans',
      payload: {
        order_id: orderId,
        status_code: '200',
        gross_amount: '199000.00',
        transaction_status: 'settlement',
        fraud_status: 'accept',
        signature_key: sig
      }
    });
    expect(payWh.statusCode).toBe(200);

    // Merchant is now paid ADVANCED (trialActive: false, limit 8) and can create a 3rd brand!
    const allowedBrand = await app2.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie },
      payload: { name: 'Third Brand Unlocked' }
    });
    expect(allowedBrand.statusCode).toBe(200);

    await app2.close();
  });

  it('enforces fail-closed webhooks, AI rate limits, URL XSS protection, tenant-scoped scheduler, binary PDF/CSV exports, and Backoffice controls', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    // 1. Fail-closed webhook when META_APP_SECRET is not configured
    const unconfiguredWh = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      payload: { blogId: 900001, text: 'spoofed' }
    });
    expect(unconfiguredWh.statusCode).toBe(503);

    // 2. Anonymous AI drafting rate limit (5 per 15m -> 6th returns 429)
    for (let i = 0; i < 5; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v2/integrations/ai/natural-language-scheduling',
        payload: { prompt: `Test prompt ${i}`, network: 'linkedin', language: 'id' }
      });
      expect(r.statusCode).toBe(200);
    }
    const limitedAi = await app.inject({
      method: 'POST',
      url: '/api/v2/integrations/ai/natural-language-scheduling',
      payload: { prompt: 'Sixth prompt blocked', network: 'linkedin', language: 'id' }
    });
    expect(limitedAi.statusCode).toBe(429);
    expect(limitedAi.headers['retry-after']).toBeDefined();

    // 3. Provision verified Admin + register Standard User
    const admin = await provisionVerifiedAdmin(app, repo, {
      name: 'Owner',
      email: 'owner@beeloftmetric.biz.id',
      password: 'OwnerPassword123'
    });
    const adminCookie = admin.cookie;
    const adminBlogId = admin.primaryBlogId;

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Member', email: 'member@agency.id', password: 'MemberPassword123' }
    });
    const memberCookie = extractCookieHeader(regMember.headers['set-cookie']);
    const memberUserId = regMember.json().user.userId as number;

    // 4. Reject javascript: XSS URL in SmartLink buttons
    const slCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/smart-links/links',
      headers: { cookie: adminCookie },
      payload: { blogId: adminBlogId, title: 'Safe Bio', slug: 'safe-bio' }
    });
    const slId = slCreate.json().data.id as string;
    const xssBtn = await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${slId}`,
      headers: { cookie: adminCookie },
      payload: {
        buttons: [{ id: 'b1', label: 'Bad', url: 'javascript:alert(1)', active: true, clicks: 0 }]
      }
    });
    expect(xssBtn.statusCode).toBe(400);

    // 5. Non-admin run-scheduler is isolated to their own account (never publishes Admin's due post)
    const pastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString().slice(0, 16);
    await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: adminCookie },
      payload: {
        blogId: adminBlogId,
        scheduledAt: pastIso,
        text: 'Admin scheduled announcement',
        networks: ['instagram']
      }
    });
    const memberRun = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/run-scheduler',
      headers: { cookie: memberCookie }
    });
    expect(memberRun.statusCode).toBe(200);
    expect(memberRun.json().data.checkedUsers).toBe(1);
    expect(memberRun.json().data.publishedCount).toBe(0);

    // 6. Real binary PDF 1.4 report download & RFC 4180 CSV export
    const genRep = await app.inject({
      method: 'POST',
      url: '/api/v2/reports/generate',
      headers: { cookie: adminCookie },
      payload: { blogId: adminBlogId, title: 'Monthly Executive Deck', format: 'PDF' }
    });
    expect(genRep.statusCode).toBe(200);
    const repId = genRep.json().data.id as string;

    const dlPdf = await app.inject({
      method: 'GET',
      url: `/api/v2/reports/${repId}/download`,
      headers: { cookie: adminCookie }
    });
    expect(dlPdf.statusCode).toBe(200);
    expect(dlPdf.headers['content-type']).toBe('application/pdf');
    expect(dlPdf.rawPayload.toString('latin1').startsWith('%PDF-1.4')).toBe(true);
    expect(dlPdf.rawPayload.toString('latin1')).toContain('%%EOF');

    const dlCsv = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/export.csv?blogId=${adminBlogId}&network=brandSummary&days=30`,
      headers: { cookie: adminCookie }
    });
    expect(dlCsv.statusCode).toBe(200);
    expect(dlCsv.headers['content-type']).toContain('text/csv');
    expect(dlCsv.body).toContain('date,brand,channel,impressions,reach,followers,interactions,clicks');

    // 7. Backoffice admin controls: suspend member (revokes active session immediately) & toggle coupon
    const suspendRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/backoffice/users/${memberUserId}`,
      headers: { cookie: adminCookie },
      payload: { status: 'SUSPENDED', plan: 'ADVANCED' }
    });
    expect(suspendRes.statusCode).toBe(200);
    expect(suspendRes.json().data.status).toBe('SUSPENDED');
    expect(suspendRes.json().data.plan).toBe('ADVANCED');

    const kicked = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: memberCookie }
    });
    expect(kicked.statusCode).toBe(401);

    await app.close();
  });

  it('serves API, security headers, and tracker requests directly through the Cloudflare Worker fetch handler', async () => {
    const testEnv = { ALLOW_EPHEMERAL_MEMORY_FALLBACK: 'true' };
    const reqReady = new Request('https://beeloftmetric.biz.id/api/v2/system/readiness');
    const resReady = await workerEntry.fetch(reqReady, testEnv);
    expect(resReady.status).toBe(200);
    expect(resReady.headers.get('x-content-type-options')).toBe('nosniff');
    expect(resReady.headers.get('strict-transport-security')).toContain('max-age=');
    expect(resReady.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const json = (await resReady.json()) as { ok: boolean; domain: string };
    expect(json.ok).toBe(true);
    expect(json.domain).toBe('voution.com');

    const reqTracker = new Request('https://beeloftmetric.biz.id/tracker.js');
    const resTracker = await workerEntry.fetch(reqTracker, {});
    expect(resTracker.status).toBe(200);
    expect(await resTracker.text()).toContain('https://beeloftmetric.biz.id/s/collect');

    // Oversized JSON payload rejected with 413
    const reqTooLarge = new Request('https://beeloftmetric.biz.id/api/v2/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(2 * 1024 * 1024)
      },
      body: '{}'
    });
    const resTooLarge = await workerEntry.fetch(reqTooLarge, {});
    expect(resTooLarge.status).toBe(413);
  });

  it('blocks invite account takeover, SSRF mail relays, spoofed media magic bytes, webhook replays, and unverified 2FA disable', async () => {
    const stripeSecret = 'whsec_test_replay_123';
    const midtransKey = 'SB-Mid-server-tamper-123';
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo, {
      STRIPE_WEBHOOK_SECRET: stripeSecret,
      MIDTRANS_SERVER_KEY: midtransKey,
      ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN
    });

    // 1. Provision verified Victim Admin + register Attacker User
    const victim = await provisionVerifiedAdmin(app, repo, {
      name: 'Victim Admin',
      email: 'victim@beeloftmetric.biz.id',
      password: 'VictimPassword123'
    });
    const victimCookie1 = victim.cookie;
    const victimBlogId = victim.primaryBlogId;

    const regAttacker = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Attacker', email: 'attacker@evil.test', password: 'AttackerPassword123' }
    });
    const attackerCookie = extractCookieHeader(regAttacker.headers['set-cookie']);

    // 2. Invite takeover attack: attacker invites victim's email & tries accept-invite with wrong password
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: attackerCookie },
      payload: { name: 'Victim', email: 'victim@beeloftmetric.biz.id', role: 'EDITOR' }
    });
    expect(invRes.statusCode).toBe(200);
    const inviteToken = lastInviteToken();

    const hijackAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: inviteToken, password: 'WrongGuessPassword' }
    });
    expect(hijackAttempt.statusCode).toBe(401);

    // 3. SSRF protection on custom mail relay URL
    const ssrfMeta = await app.inject({
      method: 'PUT',
      url: '/api/v2/agency-CK/org-1/smtp-configuration',
      headers: { cookie: attackerCookie },
      payload: { smtpHost: 'http://169.254.169.254/latest/meta-data/' }
    });
    expect(ssrfMeta.statusCode).toBe(400);

    const ssrfLocal = await app.inject({
      method: 'PUT',
      url: '/api/v2/agency-CK/org-1/smtp-configuration',
      headers: { cookie: attackerCookie },
      payload: { smtpHost: 'https://127.0.0.1/internal' }
    });
    expect(ssrfLocal.statusCode).toBe(400);

    // 4. Spoofed MIME upload (HTML script claiming to be image/png) blocked by magic-byte check
    const spoofedB64 = Buffer.from('<script>alert(1)</script>').toString('base64');
    const spoofedUpload = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie: victimCookie1 },
      payload: {
        blogId: victimBlogId,
        filename: 'evil.png',
        mimeType: 'image/png',
        dataBase64: spoofedB64
      }
    });
    expect(spoofedUpload.statusCode).toBe(400);

    // Real PNG passes and serves with sandbox CSP header
    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const validUpload = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie: victimCookie1 },
      payload: {
        blogId: victimBlogId,
        filename: 'safe.png',
        mimeType: 'image/png',
        dataBase64: tinyPngB64
      }
    });
    expect(validUpload.statusCode).toBe(200);
    const mediaFetch = await app.inject({
      method: 'GET',
      url: `/api/v2/media/${validUpload.json().data.id}`
    });
    expect(mediaFetch.statusCode).toBe(200);
    expect(mediaFetch.headers['content-security-policy']).toContain('sandbox');

    // 5. Stripe webhook stale timestamp (>5 min old) rejected as replay
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const stripeBody = JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } });
    const staleSig = await hmacSha256Hex(stripeSecret, `${staleTs}.${stripeBody}`);
    const stripeReplay = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${staleTs},v1=${staleSig}`
      },
      payload: stripeBody
    });
    expect(stripeReplay.statusCode).toBe(400);
    expect(stripeReplay.json().error).toContain('replay');

    // 6. Midtrans gross_amount tamper rejected even with valid signature_key
    const tamperOrderId = 'BM-TAMPER-001';
    await repo.savePaymentOrder({
      orderId: tamperOrderId,
      userId: regAttacker.json().user.userId as number,
      plan: 'STARTER',
      amountIdr: 285000,
      amountUsd: 18,
      provider: 'midtrans',
      providerRef: 'snap',
      checkoutUrl: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/t',
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    const tamperedSig = await sha512Hex(`${tamperOrderId}2001000.00${midtransKey}`);
    const midtransTamper = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/midtrans',
      payload: {
        order_id: tamperOrderId,
        status_code: '200',
        gross_amount: '1000.00',
        transaction_status: 'settlement',
        fraud_status: 'accept',
        signature_key: tamperedSig
      }
    });
    expect(midtransTamper.statusCode).toBe(400);

    // 7. Password rotation revokes other active sessions + keeps rotated session valid
    const loginSession2 = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'victim@beeloftmetric.biz.id', password: 'VictimPassword123' }
    });
    const victimCookie2 = extractCookieHeader(loginSession2.headers['set-cookie']);

    const pwdChange = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: { cookie: victimCookie1 },
      payload: {
        currentPassword: 'VictimPassword123',
        newPassword: 'VictimPasswordNew456',
        notificationPrefs: { weeklyDigest: false, publishFailure: true }
      }
    });
    expect(pwdChange.statusCode).toBe(200);
    expect(pwdChange.json().data.notificationPrefs.weeklyDigest).toBe(false);
    const rotatedCookie = extractCookieHeader(pwdChange.headers['set-cookie']);

    // Old second session must be immediately revoked
    const oldSessCheck = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: victimCookie2 }
    });
    expect(oldSessCheck.statusCode).toBe(401);

    // Rotated session works and enables/guards 2FA disable
    const setup2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: { cookie: rotatedCookie }
    });
    const totpCode = await generateCurrentTotpCode(setup2fa.json().data.secret as string);
    const enable2fa = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: rotatedCookie },
      payload: { code: totpCode }
    });
    expect(enable2fa.statusCode).toBe(200);

    // Unverified disable must fail with 401
    const unverifiedDisable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: rotatedCookie },
      payload: { disable: true }
    });
    expect(unverifiedDisable.statusCode).toBe(401);

    // Password-only disable must also fail with 401 (SEC-13: TOTP code is strictly required)
    const passwordOnlyDisable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: rotatedCookie },
      payload: { disable: true, currentPassword: 'VictimPasswordNew456' }
    });
    expect(passwordOnlyDisable.statusCode).toBe(401);

    // Verified disable with valid 6-digit TOTP code succeeds
    const disableCode = await generateCurrentTotpCode(setup2fa.json().data.secret as string);
    const verifiedDisable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: rotatedCookie },
      payload: { disable: true, code: disableCode }
    });
    expect(verifiedDisable.statusCode).toBe(200);
    expect(verifiedDisable.json().data.totpEnabled).toBe(false);

    // Backoffice overview includes live readiness telemetry
    const bo = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/overview',
      headers: { cookie: rotatedCookie }
    });
    expect(bo.statusCode).toBe(200);
    expect(bo.json().data.readiness.billingProviders.midtrans).toBe(true);

    await app.close();
  });

  it('enforces real account verification, SSRF-safe website checks, live web_events summary reconciliation, and admin OAuth2 config', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const admin = await provisionVerifiedAdmin(app, repo, {
      name: 'Real Owner',
      email: 'owner@beeloftmetric.biz.id',
      password: 'OwnerPassword123'
    });
    const adminCookie = admin.cookie;
    const blogId = admin.primaryBlogId;

    const regMember = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Regular Member', email: 'member@agency.id', password: 'MemberPassword123' }
    });
    const memberCookie = extractCookieHeader(regMember.headers['set-cookie']);

    // 1. Fake tokenless social connection MUST be rejected with 400
    const fakeIg = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/brands/connections/instagram/toggle',
      headers: { cookie: adminCookie },
      payload: { blogId, handle: '@fakeaccount', connect: true }
    });
    expect(fakeIg.statusCode).toBe(400);
    expect(String(fakeIg.json().error)).toContain('Meta');

    // 2. Website verifier blocks SSRF private/loopback URLs
    const ssrfSite = await app.inject({
      method: 'POST',
      url: `/api/v2/brands/${blogId}/web/verify`,
      headers: { cookie: adminCookie },
      payload: { url: 'http://127.0.0.1:8080/internal' }
    });
    expect(ssrfSite.statusCode).toBe(400);

    // 3. Non-admin gets 403 on Backoffice OAuth app configuration
    const memberOAuth = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: memberCookie }
    });
    expect(memberOAuth.statusCode).toBe(403);

    // 4. Admin saves Google OAuth2 credentials -> secret never leaked, YouTube authorize URL immediately active
    const saveGoogle = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie },
      payload: {
        provider: 'google',
        clientId: 'google-client-id-live-test',
        clientSecret: 'google-client-secret-top-secret'
      }
    });
    expect(saveGoogle.statusCode).toBe(200);

    const listApps = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie }
    });
    expect(listApps.statusCode).toBe(200);
    const googleRow = listApps.json().data.find((r: { provider: string }) => r.provider === 'google');
    expect(googleRow.clientId).toBe('google-client-id-live-test');
    expect(googleRow.hasSecret).toBe(true);
    expect(googleRow.source).toBe('admin');
    expect(JSON.stringify(listApps.json())).not.toContain('google-client-secret-top-secret');

    const ytAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/youtube/authorize?blogId=${blogId}`,
      headers: { cookie: adminCookie }
    });
    expect(ytAuth.statusCode).toBe(200);
    expect(ytAuth.json().data.authorizeUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(ytAuth.json().data.authorizeUrl).toContain('google-client-id-live-test');

    // Also verify Pinterest & Twitch OAuth2 authorize URLs and friendly callback error redirect
    await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie },
      payload: { provider: 'pinterest', clientId: 'pin-app-123', clientSecret: 'pin-sec-456' }
    });
    const pinAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/pinterest/authorize?blogId=${blogId}`,
      headers: { cookie: adminCookie }
    });
    expect(pinAuth.statusCode).toBe(200);
    expect(pinAuth.json().data.authorizeUrl).toContain('https://www.pinterest.com/oauth/');

    await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie },
      payload: { provider: 'twitch', clientId: 'tw-app-123', clientSecret: 'tw-sec-456' }
    });
    const twAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/twitch/authorize?blogId=${blogId}`,
      headers: { cookie: adminCookie }
    });
    expect(twAuth.statusCode).toBe(200);
    expect(twAuth.json().data.authorizeUrl).toContain('https://id.twitch.tv/oauth2/authorize');

    const badCb = await app.inject({
      method: 'GET',
      url: '/api/v2/oauth/youtube/callback?code=fake&state=expired-state'
    });
    expect(badCb.statusCode).toBe(302);
    expect(String(badCb.headers.location)).toContain('/brands/connections?oauth=error&network=youtube');

    // Verify Instagram Business Login direct OAuth URL + popup postMessage bridge HTML
    await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: adminCookie },
      payload: { provider: 'instagram', clientId: 'ig-biz-123', clientSecret: 'ig-biz-sec' }
    });
    const igDirectAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/authorize?blogId=${blogId}&mode=popup&method=instagram`,
      headers: { cookie: adminCookie }
    });
    expect(igDirectAuth.statusCode).toBe(200);
    expect(igDirectAuth.json().data.authorizeUrl).toContain('https://www.instagram.com/oauth/authorize');
    expect(igDirectAuth.json().data.authorizeUrl).toContain('oaspig_');

    const popupCb = await app.inject({
      method: 'GET',
      url: '/api/v2/oauth/instagram/callback?code=fake&state=oaspig_expired'
    });
    expect(popupCb.statusCode).toBe(200);
    expect(String(popupCb.headers['content-type'])).toContain('text/html');
    expect(popupCb.body).toContain('bm-oauth-result');
    expect(popupCb.body).toContain('/api/v2/oauth/bridge.js');
    expect(popupCb.body).not.toContain('window.opener.postMessage');
    const bridgeJs = await app.inject({ method: 'GET', url: '/api/v2/oauth/bridge.js' });
    expect(bridgeJs.statusCode).toBe(200);
    expect(bridgeJs.body).toContain('window.opener.postMessage');

    // Successful popup callback with initiating session + state cookie delivers success bridge payload targeting app origin
    const igAuthorizeUrl = new URL(String(igDirectAuth.json().data.authorizeUrl));
    const igState = igAuthorizeUrl.searchParams.get('state') || '';
    const igStateCookie = extractCookieHeader(igDirectAuth.headers['set-cookie']);
    const origFetchForBridge = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.instagram.com/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'ig_short_tok', user_id: 'ig_biz_9001' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('graph.instagram.com/access_token')) {
        return new Response(JSON.stringify({ access_token: 'ig_long_tok', expires_in: 5184000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('graph.instagram.com/v25.0/me') || url.includes('graph.instagram.com/me')) {
        return new Response(
          JSON.stringify({ id: 'ig_biz_9001', username: 'voution_bridge_ig', followers_count: 120 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;
    try {
      const okPopupCb = await app.inject({
        method: 'GET',
        url: `/api/v2/oauth/instagram/callback?code=ig_ok_code&state=${encodeURIComponent(igState)}`,
        headers: { cookie: `${adminCookie}; ${igStateCookie}` }
      });
      expect(okPopupCb.statusCode).toBe(200);
      expect(String(okPopupCb.headers['content-type'])).toContain('text/html');
      expect(okPopupCb.body).toContain('bm-oauth-result');
      expect(okPopupCb.body).toContain('&quot;ok&quot;:true');
      expect(okPopupCb.body).toContain('&quot;network&quot;:&quot;instagram&quot;');
      expect(okPopupCb.body).toContain('&quot;accountHandle&quot;:&quot;@voution_bridge_ig&quot;');
      expect(okPopupCb.body).toContain('data-origin="http://localhost:80"');
      expect(okPopupCb.body).toContain('/api/v2/oauth/bridge.js');
      expect(okPopupCb.body).not.toContain('window.opener.postMessage');
    } finally {
      globalThis.fetch = origFetchForBridge;
    }

    // 5. Real tracker.js domain connection + live /s/collect hits reconcile into Website & Brand Summary
    const before = await app.inject({
      method: 'GET', url: '/api/v2/settings/brands/connections?blogId=' + blogId, headers: { cookie: adminCookie }
    });
    const key = before.json().trackingKey;
    const site = vi.spyOn(httpsTransport, 'requestPublicHttps')
      .mockResolvedValueOnce(new Response('tracker.js ' + key))
      .mockResolvedValueOnce(new Response('<script src="/tracker.js" data-key="' + key + '"></script>'));
    const missing = await app.inject({
      method: 'POST', url: '/api/v2/settings/brands/connections/web/toggle',
      headers: { cookie: adminCookie }, payload: { blogId, handle: 'brand.example', connect: true }
    });
    expect(missing.statusCode).toBe(400);
    const connWeb = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/brands/connections/web/toggle',
      headers: { cookie: adminCookie },
      payload: { blogId, handle: 'brand.example', connect: true }
    });
    site.mockRestore();
    expect(connWeb.statusCode).toBe(200);
    expect(connWeb.json().data.verified).toBe(true);

    const conns = await app.inject({
      method: 'GET',
      url: `/api/v2/settings/brands/connections?blogId=${blogId}`,
      headers: { cookie: adminCookie }
    });
    const trackingKey = conns.json().trackingKey as string;

    await app.inject({
      method: 'POST',
      url: '/s/collect',
      headers: { 'cf-ipcountry': 'ID' },
      payload: {
        trackingKey,
        visitorId: 'vis-real-1',
        sessionId: 'ses-real-1',
        eventType: 'pageview',
        eventName: 'page_view',
        path: '/pricing'
      }
    });

    const summary = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${blogId}&network=brandSummary&days=30`,
      headers: { cookie: adminCookie }
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().data.connected).toBe(true);
    const imprKpi = summary.json().data.kpis.find((k: { id: string }) => k.id === 'impressions');
    expect(Number(imprKpi.value)).toBeGreaterThanOrEqual(1);

    await app.close();
  });

  it('fails closed on /api/v2/auth/bootstrap-admin when ADMIN_BOOTSTRAP_TOKEN is unset or weak', async () => {
    const app = await buildApp(new NodeFilePlatformRepository(dbFile));

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'First Public User', email: 'first@public.test', password: 'PublicPassword123' }
    });
    expect(reg.statusCode).toBe(200);
    expect(reg.json().user.role).toBe('USER');

    const disabledBoot = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/bootstrap-admin',
      headers: { 'x-bootstrap-token': 'any-token-value-1234567890123456' },
      payload: { email: 'first@public.test' }
    });
    expect(disabledBoot.statusCode).toBe(503);

    await app.close();
  });

  it('strips query tokens from telemetry, redacts sensitive auth routes, and isolates visitor history by tenant', async () => {
    const repo = new NodeFilePlatformRepository(dbFile);
    const app = await buildApp(repo);

    const regA = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Tenant A', email: 'tenanta@beeloft.test', password: 'TenantAPassword123' }
    });
    const cookieA = extractCookieHeader(regA.headers['set-cookie']);
    const blogA = regA.json().primaryBlogId as number;

    const regB = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Tenant B', email: 'tenantb@beeloft.test', password: 'TenantBPassword123' }
    });
    const cookieB = extractCookieHeader(regB.headers['set-cookie']);

    // Send sensitive password-reset & invite URLs + query string through /s
    await app.inject({
      method: 'POST',
      url: '/s',
      headers: { cookie: cookieA },
      payload: {
        visitorId: 'vis-shared-123',
        sessionId: 'ses-1',
        path: '/new-password?token=rst_super_secret_token_999',
        referral: 'https://beeloftmetric.biz.id/activate-collaborator?token=inv_secret_777',
        eventName: 'route_view'
      }
    });

    await app.inject({
      method: 'POST',
      url: '/s',
      headers: { cookie: cookieA },
      payload: {
        visitorId: 'vis-shared-123',
        sessionId: 'ses-1',
        path: '/pricing?utm_source=ig&token=should_strip_456',
        referral: 'https://google.com/search?q=secret_query',
        eventName: 'route_view'
      }
    });

    // Unauthenticated readers must return 401
    const unauthApvid = await app.inject({ method: 'GET', url: '/s/apvid/vis-shared-123' });
    expect(unauthApvid.statusCode).toBe(401);

    const unauthRecent = await app.inject({
      method: 'GET',
      url: '/api/v2/attribution/recent?visitorId=vis-shared-123'
    });
    expect(unauthRecent.statusCode).toBe(401);

    // Tenant B must not see Tenant A's visitor events, and explicit foreign blogId returns 404
    const crossTenant = await app.inject({
      method: 'GET',
      url: '/s/apvid/vis-shared-123',
      headers: { cookie: cookieB }
    });
    expect(crossTenant.statusCode).toBe(200);
    expect(crossTenant.json().events).toHaveLength(0);

    const foreignBlog = await app.inject({
      method: 'GET',
      url: `/s/apvid/vis-shared-123?blogId=${blogA}`,
      headers: { cookie: cookieB }
    });
    expect(foreignBlog.statusCode).toBe(404);

    // Tenant A sees its own sanitized events with zero tokens or query strings
    const ownEvents = await app.inject({
      method: 'GET',
      url: `/s/apvid/vis-shared-123?blogId=${blogA}`,
      headers: { cookie: cookieA }
    });
    expect(ownEvents.statusCode).toBe(200);
    const bodyStr = JSON.stringify(ownEvents.json());
    expect(bodyStr).not.toContain('rst_super_secret_token_999');
    expect(bodyStr).not.toContain('inv_secret_777');
    expect(bodyStr).not.toContain('should_strip_456');
    expect(bodyStr).not.toContain('secret_query');
    expect(ownEvents.json().events.some((e: { path: string }) => e.path === '/auth/redacted')).toBe(true);
    expect(ownEvents.json().events.some((e: { path: string }) => e.path === '/pricing')).toBe(true);

    // Authenticated attribution/recent also returns only sanitized paths
    const ownRecent = await app.inject({
      method: 'GET',
      url: '/api/v2/attribution/recent',
      headers: { cookie: cookieA }
    });
    expect(ownRecent.statusCode).toBe(200);
    expect(JSON.stringify(ownRecent.json())).not.toContain('rst_super_secret_token_999');

    await app.close();
  });
});
