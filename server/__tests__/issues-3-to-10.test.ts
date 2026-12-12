import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildBrowserTestApp as buildApp,
  installVerificationTokenCapture,
  lastVerificationToken
} from './testBrowserApp.js';
installVerificationTokenCapture();
import { runScheduledJobs } from '../jobs/scheduler.js';
import { generateCurrentTotpCode, hmacSha256Hex } from '../security/crypto.js';
import { publishPostToConnectedNetworks } from '../services/oauthAndSocial.js';
import { utcIsoToZonedLocal, zonedLocalToUtcIso } from '../services/timezone.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import {
  WorkspaceConflictError,
  type D1DatabaseLike,
  type D1PreparedStatementLike
} from '../types.js';
import { lastInviteToken } from './inviteTokenHelper.js';

const TEST_BOOTSTRAP_TOKEN = 'bm_test_bootstrap_secret_token_2026_x9k2';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

/**
 * Real SQLite-backed D1 adapter using Node 24's built-in node:sqlite DatabaseSync.
 * Executes db.batch() inside a genuine SQLite transaction to match Cloudflare D1 semantics.
 */
function createSqliteD1Adapter(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = raw.prepare(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      raw.exec('BEGIN');
      try {
        const out: unknown[] = [];
        for (const stmt of statements) {
          out.push((stmt as SqlitePrepared)._runInTransaction());
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      raw.exec(query);
      return { ok: true };
    }
  };

  return { db, raw };
}

async function provisionVerifiedAdmin(
  app: Awaited<ReturnType<typeof buildApp>>,
  repo: D1PlatformRepository,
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

describe('Audit Remediation Issues #3 through #10 (Real SQLite D1 + API + Services)', { timeout: 20000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('executes SQL migrations 0001..0003 idempotently twice on real SQLite', async () => {
    const { raw } = createSqliteD1Adapter();
    const migDir = path.resolve(process.cwd(), 'migrations');
    const files = [
      '0001_production_schema.sql',
      '0002_hardening_sequences_and_ratelimits.sql',
      '0003_concurrency_counters_and_billing.sql'
    ];

    // Run all migrations twice to confirm CI deploy loop idempotency
    for (let pass = 0; pass < 2; pass += 1) {
      for (const file of files) {
        const sql = await fs.readFile(path.join(migDir, file), 'utf-8');
        expect(() => raw.exec(sql)).not.toThrow();
      }
    }

    const tables = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));
    expect(tableNames.has('user_revisions')).toBe(true);
    expect(tableNames.has('daily_api_counters')).toBe(true);
    expect(tableNames.has('coupon_redemptions')).toBe(true);
    expect(tableNames.has('billing_fulfillment_locks')).toBe(true);
  });

  it('Issue #3: requires TOTP 2FA on invite acceptance for existing 2FA accounts and rejects /totp/setup with 409 once enabled', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const ownerReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Workspace Owner', email: 'owner3@beeloft.test', password: 'OwnerPassword123' }
    });
    const ownerCookie = extractCookieHeader(ownerReg.headers['set-cookie']);

    const collabReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: '2FA Collab', email: 'collab2fa@beeloft.test', password: 'CollabPassword123' }
    });
    const collabCookie = extractCookieHeader(collabReg.headers['set-cookie']);

    // Enable 2FA on collaborator account
    const setup1 = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: { cookie: collabCookie }
    });
    expect(setup1.statusCode).toBe(200);
    const secret = setup1.json().data.secret as string;
    const validCode = await generateCurrentTotpCode(secret);

    const enable = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/tokens',
      headers: { cookie: collabCookie },
      payload: { code: validCode }
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().data.totpEnabled).toBe(true);

    // Calling /totp/setup again while 2FA is active must return 409 without leaking the secret
    const setupLeak = await app.inject({
      method: 'POST',
      url: '/api/v2/settings/users/totp/setup',
      headers: { cookie: collabCookie }
    });
    expect(setupLeak.statusCode).toBe(409);
    expect(JSON.stringify(setupLeak.json())).not.toContain(secret);

    // Owner invites the 2FA-enabled collaborator
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v2/user-management/invite',
      headers: { cookie: ownerCookie },
      payload: { name: '2FA Collab', email: 'collab2fa@beeloft.test', role: 'EDITOR' }
    });
    expect(invRes.statusCode).toBe(200);
    const inviteToken = lastInviteToken();

    // 1. Accepting invite with password only must prompt for 2FA and issue NO session cookie
    const noTotp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: inviteToken, password: 'CollabPassword123' }
    });
    expect(noTotp.statusCode).toBe(200);
    expect(noTotp.json().ok).toBe(false);
    expect(noTotp.json().requiresTwoFactor).toBe(true);
    expect(noTotp.headers['set-cookie']).toBeUndefined();
    expect((await repo.getInvitation(inviteToken))?.status).toBe('PENDING');

    // 2. Accepting invite with wrong TOTP code must return 401 and leave invitation PENDING
    const badTotp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: inviteToken, password: 'CollabPassword123', totpCode: '000000' }
    });
    expect(badTotp.statusCode).toBe(401);
    expect(badTotp.headers['set-cookie']).toBeUndefined();
    expect((await repo.getInvitation(inviteToken))?.status).toBe('PENDING');

    // 3. Accepting invite with valid live TOTP code succeeds and issues session cookie
    const goodTotp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/accept-invite',
      payload: { token: inviteToken, password: 'CollabPassword123', totpCode: validCode }
    });
    expect(goodTotp.statusCode).toBe(200);
    expect(goodTotp.json().ok).toBe(true);
    expect(extractCookieHeader(goodTotp.headers['set-cookie'])).toContain('_bm_session=');
    expect((await repo.getInvitation(inviteToken))?.status).toBe('ACCEPTED');

    await app.close();
  });

  it('Issue #4: enforces D1 optimistic concurrency, preserves overlapping edits, and stops tracking beacons from overwriting workspace_json', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Concurrency Team', email: 'conc@beeloft.test', password: 'ConcPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const blogId = reg.json().primaryBlogId as number;
    const userId = reg.json().user.userId as number;

    // 1. Direct stale snapshot saveUser must reject with WorkspaceConflictError (409)
    const snapA = (await repo.getUserById(userId))!;
    const snapB = (await repo.getUserById(userId))!;
    expect(snapA.version).toBe(1);
    expect(snapB.version).toBe(1);

    snapA.workspace.brands[0].name = 'Committed Brand A';
    await repo.saveUser(snapA);
    expect(snapA.version).toBe(2);

    snapB.workspace.brands[0].timezone = 'UTC';
    await expect(repo.saveUser(snapB)).rejects.toThrow(WorkspaceConflictError);

    const afterConflict = (await repo.getUserById(userId))!;
    expect(afterConflict.workspace.brands[0].name).toBe('Committed Brand A');
    expect(afterConflict.workspace.brands[0].timezone).toBe('Asia/Jakarta');

    // 2. Tracking beacons (/s/collect, /s/session, /s) NEVER mutate users.workspace_json or version
    const versionBeforeBeacons = afterConflict.version;
    const trackingKey = afterConflict.workspace.brands[0].trackingKey;

    const [collectRes, sessionRes, eventRes] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/s/collect',
        headers: { 'cf-ipcountry': 'ID' },
        payload: {
          trackingKey,
          visitorId: 'vis-conc-1',
          sessionId: 'ses-conc-1',
          eventType: 'pageview',
          eventName: 'page_view',
          path: '/landing'
        }
      }),
      app.inject({
        method: 'POST',
        url: '/s/session',
        headers: { cookie, 'cf-ipcountry': 'ID' },
        payload: { visitorId: 'vis-conc-1', path: '/dashboard' }
      }),
      app.inject({
        method: 'POST',
        url: '/s',
        headers: { cookie, 'cf-ipcountry': 'ID' },
        payload: { visitorId: 'vis-conc-1', sessionId: 'ses-conc-1', path: '/pricing', eventName: 'route_view' }
      })
    ]);
    expect(collectRes.statusCode).toBe(200);
    expect(sessionRes.statusCode).toBe(200);
    expect(eventRes.statusCode).toBe(200);

    const afterBeacons = (await repo.getUserById(userId))!;
    expect(afterBeacons.version).toBe(versionBeforeBeacons);

    // Real-time analytics, summary, and attribution/recent still derive live web data cleanly
    const rt = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/realtime?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(rt.statusCode).toBe(200);
    expect(rt.json().data.connected).toBe(true);
    expect(rt.json().data.activeVisitors).toBe(1);

    const recent = await app.inject({
      method: 'GET',
      url: '/api/v2/attribution/recent',
      headers: { cookie }
    });
    expect(recent.statusCode).toBe(200);
    expect(recent.json().data.length).toBeGreaterThanOrEqual(2);

    // 3. Overlapping brand rename + timezone update + /s/collect beacon all survive cleanly
    const [renameRes, tzRes, beaconRes] = await Promise.all([
      app.inject({
        method: 'PATCH',
        url: `/api/v2/brands/${blogId}`,
        headers: { cookie },
        payload: { name: 'Merged Final Brand' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/profile/timezone',
        headers: { cookie },
        payload: { blogId, timezone: 'America/New_York' }
      }),
      app.inject({
        method: 'POST',
        url: '/s/collect',
        payload: { trackingKey, visitorId: 'vis-conc-2', sessionId: 'ses-conc-2', path: '/features' }
      })
    ]);
    expect(renameRes.statusCode).toBe(200);
    expect(tzRes.statusCode).toBe(200);
    expect(beaconRes.statusCode).toBe(200);

    const finalUser = (await repo.getUserById(userId))!;
    expect(finalUser.workspace.brands[0].name).toBe('Merged Final Brand');
    expect(finalUser.workspace.brands[0].timezone).toBe('America/New_York');

    await app.close();
  });

  it('Issue #5: isolates daily API call counter from platform_meta so concurrent reads never clobber OAuth secrets or invoices', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const admin = await provisionVerifiedAdmin(app, repo, {
      name: 'Meta Admin',
      email: 'metaadmin@beeloft.test',
      password: 'MetaPassword123'
    });

    // Save initial OAuth secret + invoice in platform_meta
    const saveGoogle = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: { provider: 'google', clientId: 'g-id-1', clientSecret: 'g-secret-1' }
    });
    expect(saveGoogle.statusCode).toBe(200);

    await repo.recordInvoice({
      id: 'INV-KEEP-001',
      date: '2026-12-01',
      customerEmail: 'buyer@beeloft.test',
      plan: 'STARTER',
      amountUsd: 18,
      status: 'PAID'
    });

    // Run concurrent /api/admin/userstatus reads + counter increments + another OAuth save
    const results = await Promise.all([
      ...Array.from({ length: 8 }, () =>
        app.inject({
          method: 'GET',
          url: '/api/admin/userstatus',
          headers: { cookie: admin.cookie }
        })
      ),
      app.inject({
        method: 'PUT',
        url: '/api/v2/backoffice/oauth-apps',
        headers: { cookie: admin.cookie },
        payload: { provider: 'pinterest', clientId: 'pin-id-2', clientSecret: 'pin-secret-2' }
      })
    ]);
    for (const r of results) {
      expect(r.statusCode).toBe(200);
    }

    const metaAfter = await repo.getGlobalMeta();
    expect(metaAfter.apiCallsToday).toBeGreaterThanOrEqual(8);
    expect(metaAfter.oauthAppConfig?.google?.clientSecret).toBe('g-secret-1');
    expect(metaAfter.oauthAppConfig?.pinterest?.clientSecret).toBe('pin-secret-2');
    const savedInvoices = await repo.listInvoices();
    expect(savedInvoices.some((i) => i.id === 'INV-KEEP-001')).toBe(true);

    await app.close();
  });

  it('Issue #6: hardens Stripe payment_status, multi-v1 signature rotation, crash-retry idempotency, and atomic coupon limits', async () => {
    const stripeSecret = 'whsec_rotation_live_secret';
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN,
      STRIPE_WEBHOOK_SECRET: stripeSecret
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Billing User', email: 'billing@beeloft.test', password: 'BillingPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const userId = reg.json().user.userId as number;

    // Move user to FREE first so upgrade is unambiguous
    const uRow = (await repo.getUserById(userId))!;
    uRow.plan = 'FREE';
    uRow.workspace.user.plan = 'FREE';
    uRow.workspace.user.trialActive = false;
    uRow.workspace.user.trialEndsAt = null;
    await repo.saveUser(uRow);

    // Create a pending Stripe order
    const orderId = `BM-${userId}-STRIPE-001`;
    await repo.savePaymentOrder({
      orderId,
      userId,
      plan: 'ADVANCED',
      amountIdr: 790000,
      amountUsd: 49,
      provider: 'stripe',
      providerRef: 'cs_test_1',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });

    const signStripe = async (body: string, extraV1 = false) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const validV1 = await hmacSha256Hex(stripeSecret, `${ts}.${body}`);
      return extraV1
        ? `t=${ts},v1=0000oldrotatedsig,v1=${validV1},v1=ffffnextsig`
        : `t=${ts},v1=${validV1}`;
    };

    // 1. checkout.session.completed with payment_status: 'unpaid' MUST NOT activate plan
    const unpaidBody = JSON.stringify({
      type: 'checkout.session.completed',
      data: {
        object: {
          client_reference_id: orderId,
          metadata: { order_id: orderId },
          payment_status: 'unpaid',
          currency: 'usd',
          amount_total: 4900
        }
      }
    });
    const unpaidRes = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(unpaidBody)
      },
      payload: unpaidBody
    });
    expect(unpaidRes.statusCode).toBe(200);
    expect((await repo.getUserById(userId))?.plan).toBe('FREE');
    expect((await repo.getPaymentOrder(orderId))?.status).toBe('PENDING');

    // 2. Amount mismatch rejected with 400
    const badAmountBody = JSON.stringify({
      type: 'checkout.session.async_payment_succeeded',
      data: {
        object: {
          client_reference_id: orderId,
          metadata: { order_id: orderId },
          payment_status: 'paid',
          currency: 'usd',
          amount_total: 100
        }
      }
    });
    const badAmtRes = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(badAmountBody, true)
      },
      payload: badAmountBody
    });
    expect(badAmtRes.statusCode).toBe(400);
    expect((await repo.getUserById(userId))?.plan).toBe('FREE');

    // 3. Simulate crash after saveUser (before order marked PAID), then retry with multi-v1 header
    const paidBody = JSON.stringify({
      type: 'checkout.session.async_payment_succeeded',
      data: {
        object: {
          client_reference_id: orderId,
          metadata: { order_id: orderId },
          payment_status: 'paid',
          currency: 'usd',
          amount_total: 4900
        }
      }
    });
    const origRecordInvoice = repo.recordInvoice.bind(repo);
    let failOnce = true;
    vi.spyOn(repo, 'recordInvoice').mockImplementation(async (inv) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('Simulated transient D1 failure before order completion');
      }
      return origRecordInvoice(inv);
    });

    const crashedAttempt = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(paidBody, true)
      },
      payload: paidBody
    });
    expect(crashedAttempt.statusCode).toBe(500);
    // Order is still PENDING and lock was released so retry can complete cleanly
    expect((await repo.getPaymentOrder(orderId))?.status).toBe('PENDING');

    // Retry delivery (plus duplicate replay) with multi-v1 signature header
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(paidBody, true)
      },
      payload: paidBody
    });
    expect(retryRes.statusCode).toBe(200);

    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/billing/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': await signStripe(paidBody, true)
      },
      payload: paidBody
    });
    expect(replayRes.statusCode).toBe(200);

    expect((await repo.getPaymentOrder(orderId))?.status).toBe('PAID');
    expect((await repo.getUserById(userId))?.plan).toBe('ADVANCED');
    const finalMeta = await repo.getGlobalMeta();
    const allInvoices = await repo.listInvoices();
    const orderInvoices = allInvoices.filter((i) => i.id === `INV-${orderId}`);
    expect(orderInvoices).toHaveLength(1);

    // 4. Concurrent limited coupon (maxRedemptions = 1) permits only 1 checkout
    finalMeta.coupons.push({
      id: 'cpn-vip1',
      code: 'VIP100',
      discountPct: 100,
      planTarget: 'STARTER',
      redemptions: 0,
      maxRedemptions: 1,
      active: true
    });
    await repo.saveGlobalMeta(finalMeta);

    const concurrentCheckouts = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v2/billing/checkout',
        headers: { cookie },
        payload: { plan: 'STARTER', provider: 'stripe', couponCode: 'VIP100' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v2/billing/checkout',
        headers: { cookie },
        payload: { plan: 'STARTER', provider: 'stripe', couponCode: 'VIP100' }
      }),
      app.inject({
        method: 'POST',
        url: '/api/v2/billing/checkout',
        headers: { cookie },
        payload: { plan: 'STARTER', provider: 'stripe', couponCode: 'VIP100' }
      })
    ]);
    const okCount = concurrentCheckouts.filter((r) => r.statusCode === 200).length;
    const blockedCount = concurrentCheckouts.filter((r) => r.statusCode === 400).length;
    expect(okCount).toBe(1);
    expect(blockedCount).toBe(2);
    expect(await repo.countCouponRedemptions('VIP100')).toBe(1);
    const free = () => app.inject({
      method: 'POST', url: '/api/v2/billing/checkout', headers: { cookie }, payload: { plan: 'FREE' }
    });
    expect((await free()).statusCode).toBe(400);
    for (let i = 0; i < 10; i++) await free();
    expect((await free()).statusCode).toBe(429);

    await app.close();
  });

  it('Issue #7: downgrades expired paid plans to FREE after validUntil passes while keeping ADMIN unlimited', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const admin = await provisionVerifiedAdmin(app, repo, {
      name: 'Root Admin',
      email: 'root7@beeloft.test',
      password: 'AdminPassword123'
    });

    const userReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Paid Customer', email: 'paid7@beeloft.test', password: 'PaidPassword123' }
    });
    const userCookie = extractCookieHeader(userReg.headers['set-cookie']);
    const userId = userReg.json().user.userId as number;

    // Assign expired paid ADVANCED subscription (trialActive = false, validUntil in the past)
    const paidUser = (await repo.getUserById(userId))!;
    paidUser.plan = 'ADVANCED';
    paidUser.workspace.user.plan = 'ADVANCED';
    paidUser.workspace.user.trialActive = false;
    paidUser.workspace.user.trialEndsAt = null;
    paidUser.workspace.user.brandLimit = 15;
    paidUser.workspace.user.validUntil = new Date(Date.now() - 60_000).toISOString();
    await repo.saveUser(paidUser);

    // Next authenticated request automatically downgrades expired paid plan to FREE
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: userCookie }
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().plan).toBe('FREE');
    expect(statusRes.json().brandLimit).toBe(1);

    // Creating a second brand is blocked on downgraded FREE plan
    const blockedBrand = await app.inject({
      method: 'POST',
      url: '/api/v2/brands',
      headers: { cookie: userCookie },
      payload: { name: 'Second Brand After Expiry' }
    });
    expect(blockedBrand.statusCode).toBe(403);

    // Admin remains permanently unlimited
    const adminStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: admin.cookie }
    });
    expect(adminStatus.statusCode).toBe(200);
    expect(adminStatus.json().plan).toBe('ENTERPRISE_CUSTOM');
    expect(adminStatus.json().brandLimit).toBe(999999);

    await app.close();
  });

  it('Issue #8: strips igdirect: prefix and dispatches to graph.instagram.com/v25.0/me while keeping Facebook-linked IG on graph.facebook.com', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'IG Publisher', email: 'igpub@beeloft.test', password: 'IgPassword123' }
    });
    const userId = reg.json().user.userId as number;
    const blogId = reg.json().primaryBlogId as number;
    const user = (await repo.getUserById(userId))!;

    const capturedCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      capturedCalls.push({ url, body });
      const payload = url.endsWith('/media') ? { id: 'creation_999' } : { id: 'published_999' };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    // 1. Direct Instagram Business Login token (igdirect: prefix)
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'igdirect:IGQ_SECRET_TOKEN_XYZ',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: '17841400111',
      accountHandle: '@direct_biz',
      updatedAt: new Date().toISOString()
    });

    const directPost = {
      id: 'pln-ig-direct',
      blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Direct IG publish test',
      firstComment: '',
      media: [{ url: 'https://beeloftmetric.biz.id/media/photo.png', type: 'IMAGE' as const }],
      networks: ['instagram' as const],
      status: 'SCHEDULED' as const,
      notes: ''
    };
    const directRes = await publishPostToConnectedNetworks({
      repo,
      workspace: user.workspace,
      post: directPost
    });
    expect(directRes.allSucceeded).toBe(true);
    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].url).toBe('https://graph.instagram.com/v25.0/me/media');
    expect(capturedCalls[0].body.access_token).toBe('IGQ_SECRET_TOKEN_XYZ');
    expect(capturedCalls[1].url).toBe('https://graph.instagram.com/v25.0/me/media_publish');
    expect(capturedCalls[1].body.access_token).toBe('IGQ_SECRET_TOKEN_XYZ');

    // 2. Facebook-linked Instagram token (no igdirect: prefix)
    capturedCalls.length = 0;
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'EAA_FACEBOOK_TOKEN_ABC',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: '17841400999',
      accountHandle: '@fb_linked_ig',
      updatedAt: new Date().toISOString()
    });

    const fbPost = {
      ...directPost,
      id: 'pln-ig-fb',
      status: 'SCHEDULED' as const,
      deliveryResults: undefined
    };
    const fbRes = await publishPostToConnectedNetworks({
      repo,
      workspace: user.workspace,
      post: fbPost
    });
    expect(fbRes.allSucceeded).toBe(true);
    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0].url).toBe('https://graph.facebook.com/v25.0/17841400999/media');
    expect(capturedCalls[0].body.access_token).toBe('EAA_FACEBOOK_TOKEN_ABC');
    expect(capturedCalls[1].url).toBe('https://graph.facebook.com/v25.0/17841400999/media_publish');
    expect(capturedCalls[1].body.access_token).toBe('EAA_FACEBOOK_TOKEN_ABC');

    await app.close();
  });

  it('Issue #9: keeps Instagram Direct and Threads unconfigured when only Meta App credentials are saved', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { ADMIN_BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN });

    const admin = await provisionVerifiedAdmin(app, repo, {
      name: 'OAuth Admin',
      email: 'oauth9@beeloft.test',
      password: 'OAuthPassword123'
    });

    // Configure ONLY Meta (Facebook Login)
    const saveMeta = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: { provider: 'meta', clientId: 'meta-fb-app-id', clientSecret: 'meta-fb-secret' }
    });
    expect(saveMeta.statusCode).toBe(200);

    const appsRes = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie }
    });
    expect(appsRes.statusCode).toBe(200);
    const rows = appsRes.json().data as Array<{ provider: string; source: string; clientId: string }>;
    expect(rows.find((r) => r.provider === 'meta')?.source).toBe('admin');
    expect(rows.find((r) => r.provider === 'instagram')?.source).toBe('none');
    expect(rows.find((r) => r.provider === 'instagram')?.clientId).toBe('');
    expect(rows.find((r) => r.provider === 'threads')?.source).toBe('none');
    expect(rows.find((r) => r.provider === 'threads')?.clientId).toBe('');

    const providersRes = await app.inject({
      method: 'GET',
      url: '/api/v2/oauth/providers',
      headers: { cookie: admin.cookie }
    });
    const providers = providersRes.json().data as Array<{
      network: string;
      configured: boolean;
      directInstagramConfigured?: boolean;
    }>;
    const igProv = providers.find((p) => p.network === 'instagram');
    const thProv = providers.find((p) => p.network === 'threads');
    expect(igProv?.configured).toBe(true);
    expect(igProv?.directInstagramConfigured).toBe(false);
    expect(thProv?.configured).toBe(false);

    // Connect via Facebook still works with Meta credentials
    const igViaFb = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/authorize?blogId=${admin.primaryBlogId}&method=facebook`,
      headers: { cookie: admin.cookie }
    });
    expect(igViaFb.statusCode).toBe(200);
    expect(igViaFb.json().data.authorizeUrl).toContain('facebook.com');

    // Direct Instagram Login & Threads reject until their own App IDs are configured
    const igDirect = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/authorize?blogId=${admin.primaryBlogId}&method=instagram`,
      headers: { cookie: admin.cookie }
    });
    expect(igDirect.statusCode).toBe(400);

    const threadsAuth = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/threads/authorize?blogId=${admin.primaryBlogId}`,
      headers: { cookie: admin.cookie }
    });
    expect(threadsAuth.statusCode).toBe(400);

    await app.close();
  });

  it('Issue #10: converts brand timezone schedules to UTC ISO and evaluates scheduler due times by epoch', async () => {
    // Unit verification of Jakarta (UTC+7) & New York (UTC-5 in Dec)
    expect(zonedLocalToUtcIso('2026-12-01T14:00', 'Asia/Jakarta')).toBe('2026-12-01T07:00:00.000Z');
    expect(utcIsoToZonedLocal('2026-12-01T07:00:00.000Z', 'Asia/Jakarta')).toBe('2026-12-01T14:00');
    expect(zonedLocalToUtcIso('2026-12-01T14:00', 'America/New_York')).toBe('2026-12-01T19:00:00.000Z');

    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Jakarta Brand', email: 'jkt10@beeloft.test', password: 'JakartaPassword123' }
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    const blogId = reg.json().primaryBlogId as number;
    const userId = reg.json().user.userId as number;

    // Connect a real Twitter OAuth credential and mock provider acceptance for epoch scheduling test
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'twitter',
      accessToken: 'tw_live_token_jakarta_test',
      refreshToken: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      accountId: 'tw-jkt-1',
      accountHandle: '@jkt_brand',
      updatedAt: new Date().toISOString()
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'tweet_jkt_1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    // 1. Schedule a naive local Jakarta time 2 minutes ago (which is +6h58m ahead of UTC clock string-wise!)
    const twoMinAgoUtc = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const twoMinAgoJakartaLocal = utcIsoToZonedLocal(twoMinAgoUtc, 'Asia/Jakarta');

    const dueCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie },
      payload: {
        blogId,
        scheduledAt: twoMinAgoJakartaLocal,
        text: 'Jakarta due post should fire immediately',
        networks: ['twitter']
      }
    });
    expect(dueCreate.statusCode).toBe(200);
    const dueSaved = dueCreate.json().data.scheduledAt as string;
    expect(dueSaved.endsWith('Z')).toBe(true);
    expect(Date.parse(dueSaved)).toBeLessThanOrEqual(Date.now());

    // 2. Schedule a naive local Jakarta time 30 minutes in the future
    const thirtyMinAheadUtc = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const thirtyMinAheadJakartaLocal = utcIsoToZonedLocal(thirtyMinAheadUtc, 'Asia/Jakarta');

    const futureCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie },
      payload: {
        blogId,
        scheduledAt: thirtyMinAheadJakartaLocal,
        text: 'Jakarta future post must wait',
        networks: ['twitter']
      }
    });
    expect(futureCreate.statusCode).toBe(200);
    const futureSaved = futureCreate.json().data.scheduledAt as string;
    expect(futureSaved.endsWith('Z')).toBe(true);
    expect(Date.parse(futureSaved)).toBeGreaterThan(Date.now() + 20 * 60 * 1000);

    // 3. Scheduler publishes ONLY the due Jakarta post, NOT the future post
    const summary = await runScheduledJobs(repo, undefined, { onlyUserId: userId });
    expect(summary.publishedCount).toBe(1);

    const postsAfter = (await repo.getUserById(userId))!.workspace.plannerPosts;
    expect(postsAfter.find((p) => p.text.includes('due post'))?.status).toBe('PUBLISHED');
    expect(postsAfter.find((p) => p.text.includes('future post'))?.status).toBe('SCHEDULED');

    await app.close();
  });
});
