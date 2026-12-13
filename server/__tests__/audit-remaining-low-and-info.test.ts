import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp, installVerificationTokenCapture, lastVerificationToken, verifyAndIssueTestApiToken } from './testBrowserApp.js';
installVerificationTokenCapture();
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createFileSqliteD1Adapter } from '../storage/sqliteD1Adapter.js';
import {
  generateTotpSecret,
  hashPassword,
  hmacSha256Hex,
  needsPasswordRehash,
  validatePasswordPolicy,
  verifyPassword
} from '../security/crypto.js';
import { isLocalOriginAllowed, isTrustedOrigin } from '../security/authGuard.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import * as mailer from '../services/mailer.js';
import { activatePaidPlan, handleMidtransWebhook, handleStripeWebhook } from '../services/billing.js';
import { createVoutioMediaServer } from '../../services/voutio-media/server.mjs';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function makeTotpCode(secretBase32: string, stepOffset = 0): Promise<string> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secretBase32.replace(/=+$/, '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const key = Buffer.from(out);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const digest = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff)) %
    1_000_000;
  return String(code).padStart(6, '0');
}

function makePkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('Audit remaining Low & Info hardening regressions (#233-#239)', () => {
  it('keeps an earlier successful resend active when the next attempt fails first', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, 'audit_low_info_test_key_32_chars_ok');
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: 'audit_low_info_test_key_32_chars_ok' });
    cleanups.push(() => app.close());
    const email = 'overlap@voution.test';
    const reg = await app.inject({
      method: 'POST', url: '/api/v2/auth/register',
      payload: { name: 'Overlap', email, password: 'StrongPassword123!' }
    });
    const headers = { cookie: extractCookie(reg.headers['set-cookie']), origin: 'https://voution.com' };
    const resend = async () => app.inject({ method: 'POST', url: '/api/v2/auth/resend-verification', headers });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const send = vi.spyOn(mailer, 'sendTransactionalEmail').mockImplementationOnce(async () => {
      await gate;
      return { delivered: true, provider: 'resend', detail: 'sent' };
    }).mockResolvedValue({ delivered: false, provider: 'resend', detail: 'failed' });
    const first = resend();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const token = lastVerificationToken(email);
    expect((await resend()).json().previousLinkPreserved).toBe(false);
    release();
    expect((await first).json().verificationEmailSent).toBe(true);
    expect((await resend()).json().previousLinkPreserved).toBe(true);
    expect((await repo.getUserByVerificationToken(token))?.email).toBe(email);
  });

  it('LOW-01/02/03/04/06/08: password policy, versioned hash, suspended check order, TOTP replay, reset invalidation, verify expiry, logout-all', async () => {
    expect(validatePasswordPolicy('short9').ok).toBe(false);
    expect(validatePasswordPolicy('a'.repeat(129)).ok).toBe(false);
    expect(validatePasswordPolicy('StrongPass123!').ok).toBe(true);

    // Existing unprefixed legacy >128-char passwords must remain verifiable even though new ones are capped at 128
    const legacyLong = 'L'.repeat(129);
    const legacySaltBuf = crypto.randomBytes(16);
    const legacySaltHex = legacySaltBuf.toString('hex');
    const legacyUnprefixedHash = crypto
      .pbkdf2Sync(legacyLong, legacySaltBuf, 100_000, 32, 'sha256')
      .toString('hex');
    expect(needsPasswordRehash(legacyUnprefixedHash)).toBe(true);
    expect(await verifyPassword(legacyLong, legacyUnprefixedHash, legacySaltHex)).toBe(true);

    // hashPassword rejects iteration counts outside verifyPassword's supported bounds
    await expect(hashPassword('StrongPass123!', undefined, 9_999)).rejects.toThrow(RangeError);

    const hashed = await hashPassword('StrongPass123!');
    expect(hashed.hashHex.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(needsPasswordRehash(hashed.hashHex)).toBe(false);
    expect(needsPasswordRehash('abcdef0123456789')).toBe(true);
    expect(await verifyPassword('StrongPass123!', hashed.hashHex, hashed.saltHex)).toBe(true);

    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, 'audit_low_info_test_key_32_chars_ok');
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: 'audit_low_info_test_key_32_chars_ok' });
    cleanups.push(() => app.close());

    // Short password rejected on register (LOW-01)
    const shortReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Short Pass', email: 'short@voution.test', password: '123456' }
    });
    expect(shortReg.statusCode).toBe(400);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Hardened Owner', email: 'hardened@voution.test', password: 'StrongPassword123!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie1 = extractCookie(reg.headers['set-cookie']);
    const userId = reg.json().user.userId as number;
    const verifyTok = lastVerificationToken('hardened@voution.test')!;

    // Expired verification token is rejected (LOW-06), and resend-verification issues a fresh working token
    const uBefore = (await repo.getUserById(userId))!;
    uBefore.workspace.user.verificationTokenExpiresAt = '2020-01-01T00:00:00.000Z';
    await repo.saveUser(uBefore);
    const expiredVerify = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: verifyTok }
    });
    expect(expiredVerify.statusCode).toBe(400);
    expect(expiredVerify.json().error).toMatch(/expired/i);

    const resendRes = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/resend-verification',
      headers: { cookie: cookie1, origin: 'https://voution.com' }
    });
    expect(resendRes.statusCode).toBe(200);
    expect(resendRes.json().previousLinkPreserved).toBe(false);
    const freshVerifyTok = lastVerificationToken('hardened@voution.test')!;
    expect(freshVerifyTok).not.toBe(verifyTok);
    const okVerify = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/verify-email',
      payload: { token: freshVerifyTok }
    });
    expect(okVerify.statusCode).toBe(200);

    // LOW-02: Suspended account with WRONG password returns 401 (not 403 suspended)
    const uSusp = (await repo.getUserById(userId))!;
    uSusp.status = 'SUSPENDED';
    await repo.saveUser(uSusp);
    const wrongPwdSusp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'hardened@voution.test', password: 'WrongPassword123!' }
    });
    expect(wrongPwdSusp.statusCode).toBe(401);
    const rightPwdSusp = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'hardened@voution.test', password: 'StrongPassword123!' }
    });
    expect(rightPwdSusp.statusCode).toBe(403);

    // Re-activate & enable TOTP to test replay protection (LOW-03)
    const uTotp = (await repo.getUserById(userId))!;
    uTotp.status = 'ACTIVE';
    const totpSecret = generateTotpSecret();
    uTotp.totpEnabled = true;
    uTotp.totpSecret = totpSecret;
    uTotp.workspace.user.totpEnabled = true;
    await repo.saveUser(uTotp);

    const codeNow = await makeTotpCode(totpSecret, 0);
    const firstOtpLogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'hardened@voution.test', password: 'StrongPassword123!', totpCode: codeNow }
    });
    expect(firstOtpLogin.statusCode).toBe(200);
    const cookie2 = extractCookie(firstOtpLogin.headers['set-cookie']);

    // Replaying exact same TOTP code in the same 30s step is rejected!
    const replayOtpLogin = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/login',
      payload: { email: 'hardened@voution.test', password: 'StrongPassword123!', totpCode: codeNow }
    });
    expect(replayOtpLogin.statusCode).toBe(401);

    // LOW-08: logout rejects untrusted cross-site Origin; logout-all revokes all sessions
    const badOriginLogout = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/logout',
      headers: { cookie: cookie2, origin: 'https://evil.example' }
    });
    expect(badOriginLogout.statusCode).toBe(403);

    const logoutAll = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/logout-all',
      headers: { cookie: cookie2, origin: 'https://voution.com' }
    });
    expect(logoutAll.statusCode).toBe(200);

    const checkOldSession = await app.inject({
      method: 'GET',
      url: '/api/admin/userstatus',
      headers: { cookie: cookie1 }
    });
    expect(checkOldSession.statusCode).toBe(401);

    // LOW-04: reset-password invalidates sibling reset tokens
    const rawReset1 = 'rst_sibling_one_test_token';
    const rawReset2 = 'rst_sibling_two_test_token';
    const expFuture = new Date(Date.now() + 3600_000).toISOString();
    await repo.createPasswordReset({
      tokenHash: crypto.createHash('sha256').update(rawReset1).digest('hex'),
      userId,
      expiresAt: expFuture,
      used: false,
      createdAt: new Date().toISOString()
    });
    await repo.createPasswordReset({
      tokenHash: crypto.createHash('sha256').update(rawReset2).digest('hex'),
      userId,
      expiresAt: expFuture,
      used: false,
      createdAt: new Date().toISOString()
    });
    const resetOk = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: rawReset1, newPassword: 'BrandNewPassword99!' }
    });
    expect(resetOk.statusCode).toBe(200);
    const siblingReset = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/reset-password',
      payload: { token: rawReset2, newPassword: 'AnotherPassword99!' }
    });
    expect(siblingReset.statusCode).toBe(400);
  });

  it('LOW-05: production runtime blocks localhost origins unless ALLOW_LOCAL_ORIGINS=true', () => {
    expect(isLocalOriginAllowed({ NODE_ENV: 'production', ALLOW_LOCAL_ORIGINS: 'false' })).toBe(false);
    expect(
      isTrustedOrigin('http://localhost:5173', { NODE_ENV: 'production', ALLOW_LOCAL_ORIGINS: 'false' })
    ).toBe(false);
    expect(
      isTrustedOrigin('http://127.0.0.1:4000', { NODE_ENV: 'production', ALLOW_LOCAL_ORIGINS: 'false' })
    ).toBe(false);
    expect(
      isTrustedOrigin('http://localhost:5173', { NODE_ENV: 'production', ALLOW_LOCAL_ORIGINS: 'true' })
    ).toBe(true);
    expect(
      isTrustedOrigin('https://voution.com', { NODE_ENV: 'production', ALLOW_LOCAL_ORIGINS: 'false' })
    ).toBe(true);
  });

  it('LOW-09/10/11/12/13/14/15/16/18/19/20 + INFO-05/11: MCP, backoffice, SmartLink, reports, billing refund, Meta callbacks', async () => {
    const { db, sqlite } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, 'audit_low_info_test_key_32_chars_ok');
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: 'audit_low_info_test_key_32_chars_ok',
      META_APP_SECRET: 'meta_callback_secret_for_test',
      MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test'
    });
    cleanups.push(() => app.close());

    // DB-07: verify D1PlatformRepository ensures all required hot indexes on bootstrap
    const indexes = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((r) => String((r as { name: string }).name));
    expect(indexes).toContain('idx_sessions_user');
    expect(indexes).toContain('idx_users_verification_token');
    expect(indexes).toContain('idx_public_smartlinks_user');
    expect(indexes).toContain('idx_public_studio_reports_user');

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Admin Owner', email: 'admin-low@voution.test', password: 'StrongPassword123!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const userId = reg.json().user.userId as number;
    const blogId = reg.json().primaryBlogId as number;
    const apiToken = await verifyAndIssueTestApiToken({
      app,
      cookie,
      email: 'admin-low@voution.test',
      password: 'StrongPassword123!'
    });

    // Promote to ADMIN for backoffice checks
    const adminRow = (await repo.getUserById(userId))!;
    adminRow.role = 'ADMIN';
    adminRow.workspace.user.role = 'ADMIN';
    adminRow.workspace.user.authorities = ['ROLE_USER', 'ROLE_ADMIN'];
    await repo.saveUser(adminRow);

    // LOW-09: unknown feature flag rejected with 400
    const badFlag = await app.inject({
      method: 'PATCH',
      url: '/api/v2/backoffice/feature-flags/ARBITRARY_INJECTED_FLAG',
      headers: { cookie, origin: 'https://voution.com' }
    });
    expect(badFlag.statusCode).toBe(400);

    // LOW-19: duplicate coupon code rejected with 409
    const cpn1 = await app.inject({
      method: 'POST',
      url: '/api/v2/backoffice/coupons',
      headers: { cookie, origin: 'https://voution.com' },
      payload: { code: 'DEDUP20', discountPct: 20, planTarget: 'STARTER' }
    });
    expect(cpn1.statusCode).toBe(200);
    const cpnDup = await app.inject({
      method: 'POST',
      url: '/api/v2/backoffice/coupons',
      headers: { cookie, origin: 'https://voution.com' },
      payload: { code: 'dedup20', discountPct: 25, planTarget: 'STARTER' }
    });
    expect(cpnDup.statusCode).toBe(409);

    // Overlong coupon code (>40 chars) is rejected with 400 rather than truncated
    const cpnLong = await app.inject({
      method: 'POST',
      url: '/api/v2/backoffice/coupons',
      headers: { cookie, origin: 'https://voution.com' },
      payload: { code: `${'A'.repeat(39)} B`, discountPct: 20, planTarget: 'STARTER' }
    });
    expect(cpnLong.statusCode).toBe(400);

    // LOW-10: MCP OAuth 2.1 rejects mismatched resource indicator
    const dcr = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: {
        client_name: 'Resource Test Client',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'none'
      }
    });
    const clientId = dcr.json().client_id as string;
    const pkce = makePkcePair();
    const badResAuth = await app.inject({
      method: 'POST',
      url: '/api/v2/mcp/oauth/authorize',
      headers: { cookie, origin: 'https://voution.com' },
      payload: {
        decision: 'approve',
        client_id: clientId,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        resource: 'https://evil-other-server.example/mcp',
        scopes: ['mcp:brands:read']
      }
    });
    expect(badResAuth.statusCode).toBe(400);
    expect(badResAuth.json().oauthError).toBe('invalid_target');

    // Enable MCP scopes for LOW-11/12/13 checks
    await app.inject({
      method: 'PUT',
      url: '/api/v2/settings/users/mcp-scopes',
      headers: { cookie, origin: 'https://voution.com' },
      payload: {
        scopes: ['mcp:brands:read', 'mcp:planner:read', 'mcp:planner:publish', 'mcp:inbox:read', 'mcp:alerts:write']
      }
    });

    // LOW-12: untrustedContentNotice included on list_planner_posts and list_alerts_and_inbox
    const postsRpc = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_planner_posts', arguments: { blogId } } }
    });
    expect(postsRpc.json().result.structuredContent.untrustedContentNotice).toMatch(/untrusted/i);

    const inboxRpc = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_alerts_and_inbox', arguments: { blogId } } }
    });
    expect(inboxRpc.json().result.structuredContent.untrustedContentNotice).toMatch(/untrusted/i);

    // LOW-11: API token blocked from setting external email/webhook alert destination via MCP and REST
    const alertWriteRpc = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'update_alert_config', arguments: { blogId, config: { enabled: true, emailEnabled: true } } }
      }
    });
    expect(alertWriteRpc.json().result.isError).toBe(true);
    expect(alertWriteRpc.json().result.structuredContent.code).toBe('HUMAN_SESSION_REQUIRED');

    const alertWriteRest = await app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${blogId}/alerts/config`,
      headers: { authorization: `Bearer ${apiToken}` },
      payload: { enabled: true, emailEnabled: true }
    });
    expect(alertWriteRest.statusCode).toBe(403);
    expect(alertWriteRest.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // LOW-13: unknown assigneeEmail rejected on request_publish_approval
    const badAssigneeRpc = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'request_publish_approval',
          arguments: { blogId, text: 'Hello', networks: ['instagram'], assigneeEmail: 'stranger@evil.example' }
        }
      }
    });
    expect(badAssigneeRpc.json().result.isError).toBe(true);
    expect(badAssigneeRpc.json().result.structuredContent.code).toBe('INVALID_ASSIGNEE');

    // INFO-11: API token blocked from setting task to REJECTED
    const okQueue = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${apiToken}` },
      payload: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'request_publish_approval', arguments: { blogId, text: 'Valid post', networks: ['instagram'] } }
      }
    });
    const taskId = okQueue.json().result.structuredContent.taskId as string;
    const tokenRejectTask = await app.inject({
      method: 'PATCH',
      url: `/api/v2/tasks/${taskId}`,
      headers: { authorization: `Bearer ${apiToken}` },
      payload: { status: 'REJECTED' }
    });
    expect(tokenRejectTask.statusCode).toBe(403);
    expect(tokenRejectTask.json().code).toBe('HUMAN_SESSION_REQUIRED');

    // LOW-14: /s/collect rejects invalid trackingKey format with 400
    const badCollect = await app.inject({
      method: 'POST',
      url: '/s/collect',
      payload: { trackingKey: 'bad key!@#$' }
    });
    expect(badCollect.statusCode).toBe(400);

    // LOW-15: SmartLink rejects bad theme & projects public payload cleanly
    const slCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/smart-links/links',
      headers: { cookie },
      payload: { blogId, title: 'Clean Bio', slug: 'clean-bio-low15' }
    });
    const slId = slCreate.json().data.id as string;
    const badTheme = await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${slId}`,
      headers: { cookie },
      payload: { theme: { backgroundColor: 12345, injectedProp: 'x' } }
    });
    expect(badTheme.statusCode).toBe(400);

    await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${slId}`,
      headers: { cookie },
      payload: {
        buttons: [
          { id: 'b-active', label: 'Site', url: 'https://voution.com', active: true },
          { id: 'b-hidden', label: 'Hidden', url: 'https://voution.com/secret', active: false }
        ]
      }
    });
    const pubSl = await app.inject({ method: 'GET', url: '/api/v2/public/smart-links/clean-bio-low15' });
    expect(pubSl.statusCode).toBe(200);
    expect(pubSl.json().data.blogId).toBeUndefined();
    expect(pubSl.json().data.buttons).toHaveLength(1);
    expect(pubSl.json().data.buttons[0].counterId).toBeUndefined();

    // Preserve legacy >64-char SmartLink slug and unchanged legacy non-hex color on title-only edit
    const legacySlug = `legacy-long-smartlink-slug-${'a'.repeat(50)}`;
    const ownerWithLegacy = (await repo.getUserById(userId))!;
    const targetSl = ownerWithLegacy.workspace.smartLinks.find((s) => s.id === slId)!;
    targetSl.slug = legacySlug;
    targetSl.theme.backgroundColor = ' red ';
    await repo.saveUser(ownerWithLegacy);
    const titleOnlyEdit = await app.inject({
      method: 'PUT',
      url: `/api/v2/smart-links/links/${slId}`,
      headers: { cookie },
      payload: {
        title: 'Updated Title Only',
        slug: legacySlug,
        theme: { ...targetSl.theme }
      }
    });
    expect(titleOnlyEdit.statusCode).toBe(200);
    expect(titleOnlyEdit.json().data.slug).toBe(legacySlug);
    expect(titleOnlyEdit.json().data.theme.backgroundColor).toBe(' red ');

    // Wrong current password on profile update returns coded STEP_UP_AUTH_REQUIRED so router keeps user inline
    const wrongProfilePwd = await app.inject({
      method: 'PATCH',
      url: '/api/v2/settings/users/profile',
      headers: { cookie, origin: 'https://voution.com' },
      payload: { currentPassword: 'WrongPassword999!', newPassword: 'AnotherStrongPassword1!' }
    });
    expect(wrongProfilePwd.statusCode).toBe(401);
    expect(wrongProfilePwd.json().code).toBe('STEP_UP_AUTH_REQUIRED');

    // LOW-19: brand details PUT ignores arbitrary mass-assigned keys
    const brandPut = await app.inject({
      method: 'PUT',
      url: `/api/v2/settings/brands/${blogId}/details`,
      headers: { cookie },
      payload: { aiConfig: { tone: 'Direct', evilExtra: 'injected' }, integrations: { slack: true, bogus: 'nope' } }
    });
    expect(brandPut.statusCode).toBe(200);
    expect(brandPut.json().data.aiConfig.evilExtra).toBeUndefined();
    expect(brandPut.json().data.integrations.bogus).toBeUndefined();

    // INFO-05: Meta data-deletion verifies signed_request HMAC-SHA256, persists idempotently, and serves status
    const payloadB64 = Buffer.from(JSON.stringify({ user_id: 'fb_user_42', algorithm: 'HMAC-SHA256' })).toString('base64url');
    const sigHex = await hmacSha256Hex('meta_callback_secret_for_test', payloadB64);
    const sigB64 = Buffer.from(sigHex, 'hex').toString('base64url');
    const metaDel = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/meta/data-deletion',
      payload: { signed_request: `${sigB64}.${payloadB64}` }
    });
    expect(metaDel.statusCode).toBe(200);
    const delCode = metaDel.json().confirmation_code as string;
    expect(delCode).toMatch(/^mdd_/);
    expect(metaDel.json().url).toContain(`/legal/data-deletion?code=${delCode}`);

    // Idempotent repeat returns the same confirmation code and public status lookup succeeds
    const metaDelRepeat = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/meta/data-deletion',
      payload: { signed_request: `${sigB64}.${payloadB64}` }
    });
    expect(metaDelRepeat.statusCode).toBe(200);
    expect(metaDelRepeat.json().confirmation_code).toBe(delCode);

    const statusRes = await app.inject({
      method: 'GET',
      url: `/api/v2/public/meta/data-deletion/${delCode}`
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().data).toMatchObject({ confirmationCode: delCode, status: 'PENDING' });

    // Prototype property names like toString must return 404 (not 200)
    const protoStatus = await app.inject({
      method: 'GET',
      url: '/api/v2/public/meta/data-deletion/toString'
    });
    expect(protoStatus.statusCode).toBe(404);

    // Seed a matching Facebook identity, a matching Meta credential, and an unrelated YouTube credential
    const metaSeedUser = (await repo.getUserById(userId))!;
    metaSeedUser.workspace.user.socialIdentities = [
      {
        provider: 'facebook',
        providerUserId: 'fb_user_42',
        email: metaSeedUser.email,
        linkedAt: new Date().toISOString()
      }
    ];
    const seedBrand = metaSeedUser.workspace.brands.find((b) => b.blogId === blogId)!;
    seedBrand.connections.facebook.connected = true;
    seedBrand.connections.facebook.verified = true;
    seedBrand.connections.facebook.accountId = 'fb_user_42';
    seedBrand.connections.facebook.accountHandle = 'FB User 42';
    seedBrand.connections.youtube.connected = true;
    seedBrand.connections.youtube.verified = true;
    seedBrand.connections.youtube.accountId = 'yt_keep_42';
    seedBrand.connections.youtube.accountHandle = 'YT Keep 42';
    await repo.saveUser(metaSeedUser);
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'facebook',
      accessToken: 'fb_tok_to_delete',
      refreshToken: null,
      expiresAt: null,
      accountId: 'fb_user_42',
      accountHandle: 'FB User 42',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'youtube',
      accessToken: 'yt_tok_must_stay',
      refreshToken: null,
      expiresAt: null,
      accountId: 'yt_keep_42',
      accountHandle: 'YT Keep 42',
      updatedAt: new Date().toISOString()
    });

    // A Page credential may belong to a password-only account without a Facebook identity.
    const passwordOnly = (await repo.getUserById(userId))!;
    passwordOnly.workspace.user.socialIdentities = [];
    await repo.saveUser(passwordOnly);
    const facebook = (await repo.getOAuthCredential(blogId, 'facebook'))!;
    await repo.saveOAuthCredential({ ...facebook, accountId: 'legacy_page' });
    const unresolved = await app.inject({
      method: 'POST', url: `/api/v2/backoffice/meta/data-deletion/${delCode}/complete`,
      headers: { cookie, origin: 'https://voution.com' }
    });
    expect(unresolved.statusCode).toBe(409);
    expect(unresolved.json().code).toBe('META_GRANTOR_RESOLUTION_REQUIRED');
    await repo.saveOAuthCredential(facebook);
    const linked = (await repo.getUserById(userId))!;
    linked.workspace.user.socialIdentities = metaSeedUser.workspace.user.socialIdentities;
    await repo.saveUser(linked);

    const invalidTarget = await app.inject({
      method: 'POST',
      url: `/api/v2/backoffice/meta/data-deletion/${delCode}/complete`,
      headers: { cookie, origin: 'https://voution.com' },
      payload: { grantorResolved: true, additionalTargets: [{ blogId: blogId + 99999, network: 'facebook' }] }
    });
    expect(invalidTarget.statusCode).toBe(400);
    expect(await repo.getOAuthCredential(blogId, 'facebook')).toBeTruthy();
    expect((await repo.getUserById(userId))!.workspace.user.socialIdentities).toHaveLength(1);

    // Operator backoffice workflow completes Meta deletion request, erases linked Meta data,
    // preserves unrelated credentials, and updates public status to COMPLETED.
    const completeDel = await app.inject({
      method: 'POST',
      url: `/api/v2/backoffice/meta/data-deletion/${delCode}/complete`,
      headers: { cookie, origin: 'https://voution.com' }
    });
    expect(completeDel.statusCode).toBe(200);
    expect(completeDel.json().data.status).toBe('COMPLETED');
    const afterDelUser = (await repo.getUserById(userId))!;
    expect(afterDelUser.workspace.user.socialIdentities ?? []).toEqual([]);
    const afterDelBrand = afterDelUser.workspace.brands.find((b) => b.blogId === blogId)!;
    expect(afterDelBrand.connections.facebook.connected).toBe(false);
    expect(await repo.getOAuthCredential(blogId, 'facebook')).toBeNull();
    const keptYoutubeCred = await repo.getOAuthCredential(blogId, 'youtube');
    expect(keptYoutubeCred?.accountId).toBe('yt_keep_42');
    expect(afterDelBrand.connections.youtube.connected).toBe(true);
    const afterCompleteStatus = await app.inject({
      method: 'GET',
      url: `/api/v2/public/meta/data-deletion/${delCode}`
    });
    expect(afterCompleteStatus.statusCode).toBe(200);
    expect(afterCompleteStatus.json().data.status).toBe('COMPLETED');

    // Malformed JSON null signed_request payload returns 401 (never 500)
    const nullSignedReq = `${'A'.repeat(43)}.bnVsbA`;
    const nullMetaDel = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/meta/data-deletion',
      payload: { signed_request: nullSignedReq }
    });
    expect(nullMetaDel.statusCode).toBe(401);
    const nullMetaDeauth = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/meta/deauthorize',
      payload: { signed_request: nullSignedReq }
    });
    expect(nullMetaDeauth.statusCode).toBe(401);

    const badMetaDel = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/meta/data-deletion',
      payload: { signed_request: `invalid.${payloadB64}` }
    });
    expect(badMetaDel.statusCode).toBe(401);

    // DB-13: claimToken-bound payment fulfillment prevents wrong-token completion
    const claimOrderId = 'ORD-CLAIM-TOKEN-TEST';
    await repo.savePaymentOrder({
      orderId: claimOrderId,
      userId,
      plan: 'STARTER',
      amountIdr: 49000,
      amountUsd: 5,
      provider: 'midtrans',
      providerRef: null,
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    expect(await repo.claimPaymentOrderFulfillment(claimOrderId, 120, 'claim_a')).toBe('claimed');
    expect(await repo.completePaymentOrderFulfillment(claimOrderId, new Date().toISOString(), 'claim_wrong')).toBe(false);
    expect(await repo.completePaymentOrderFulfillment(claimOrderId, new Date().toISOString(), 'claim_a')).toBe(true);

    // LOW-18: Midtrans reversal verifies status API, isolates per-order entitlement, and blocks late settlement after early refund
    const orderId = 'ORD-LOW18-TEST';
    const baseUser = (await repo.getUserById(userId))!;
    baseUser.role = 'USER';
    baseUser.plan = 'FREE';
    baseUser.workspace.user.role = 'USER';
    baseUser.workspace.user.plan = 'FREE';
    await repo.saveUser(baseUser);
    await repo.savePaymentOrder({
      orderId,
      userId,
      plan: 'ADVANCED',
      amountIdr: 199000,
      amountUsd: 19,
      provider: 'midtrans',
      providerRef: null,
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    const gross = '199000.00';
    const statusCode = '200';
    const sigKey = crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${gross}SB-Mid-server-refund-test`)
      .digest('hex');
    const settleRes = await handleMidtransWebhook({
      repo,
      env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
      payload: {
        order_id: orderId,
        status_code: statusCode,
        gross_amount: gross,
        signature_key: sigKey,
        transaction_status: 'settlement'
      }
    });
    expect(settleRes.ok).toBe(true);
    expect((await repo.getUserById(userId))!.plan).toBe('ADVANCED');

    // Forged transaction_status=refund when Midtrans status API says settlement must be rejected
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ order_id: orderId, transaction_status: 'settlement', gross_amount: gross }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const forgedRefundRes = await handleMidtransWebhook({
      repo,
      env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
      payload: {
        order_id: orderId,
        status_code: statusCode,
        gross_amount: gross,
        signature_key: sigKey,
        transaction_status: 'refund'
      }
    });
    expect(forgedRefundRes.ok).toBe(false);
    expect((await repo.getUserById(userId))!.plan).toBe('ADVANCED');

    // Verified refund via Midtrans status API downgrades the sole active funding order to FREE
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ order_id: orderId, transaction_status: 'refund', gross_amount: gross }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const refundRes = await handleMidtransWebhook({
      repo,
      env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
      payload: {
        order_id: orderId,
        status_code: statusCode,
        gross_amount: gross,
        signature_key: sigKey,
        transaction_status: 'refund'
      }
    });
    expect(refundRes.ok).toBe(true);
    expect((await repo.getUserById(userId))!.plan).toBe('FREE');
    // Full Midtrans refund also updates the invoice ledger status to REFUNDED
    const refundedInv = (await repo.listInvoices(50)).find((inv) => inv.orderId === orderId);
    expect(refundedInv?.status).toBe('REFUNDED');

    // Refunding an older order A after upgrading to order B must NOT revoke order B's active plan
    const orderA = 'ORD-LOW18-OLD-A';
    const orderB = 'ORD-LOW18-NEW-B';
    await repo.savePaymentOrder({
      orderId: orderA,
      userId,
      plan: 'STARTER',
      amountIdr: 49000,
      amountUsd: 5,
      provider: 'midtrans',
      providerRef: null,
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    await repo.savePaymentOrder({
      orderId: orderB,
      userId,
      plan: 'ADVANCED',
      amountIdr: 199000,
      amountUsd: 19,
      provider: 'midtrans',
      providerRef: null,
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    const sigA = crypto
      .createHash('sha512')
      .update(`${orderA}20049000.00SB-Mid-server-refund-test`)
      .digest('hex');
    const sigB = crypto
      .createHash('sha512')
      .update(`${orderB}200199000.00SB-Mid-server-refund-test`)
      .digest('hex');
    expect(
      (
        await handleMidtransWebhook({
          repo,
          env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
          payload: {
            order_id: orderA,
            status_code: '200',
            gross_amount: '49000.00',
            signature_key: sigA,
            transaction_status: 'settlement'
          }
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await handleMidtransWebhook({
          repo,
          env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
          payload: {
            order_id: orderB,
            status_code: '200',
            gross_amount: '199000.00',
            signature_key: sigB,
            transaction_status: 'settlement'
          }
        })
      ).ok
    ).toBe(true);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ order_id: orderA, transaction_status: 'refund', gross_amount: '49000.00' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    expect(
      (
        await handleMidtransWebhook({
          repo,
          env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
          payload: {
            order_id: orderA,
            status_code: '200',
            gross_amount: '49000.00',
            signature_key: sigA,
            transaction_status: 'refund'
          }
        })
      ).ok
    ).toBe(true);
    expect((await repo.getUserById(userId))!.plan).toBe('ADVANCED');

    // Rollout: renewing a two-month legacy stack must not assign both months to B.
    const legacy = (await repo.getUserById(userId))!;
    const prior = 'ORD-LOW18-PRIOR';
    await repo.savePaymentOrder({ ...(await repo.getPaymentOrder(orderB))!, orderId: prior });
    legacy.workspace.user.creditedOrderIds = [prior, orderB];
    legacy.workspace.user.validUntil = new Date(Date.now() + 50 * 86400000).toISOString();
    delete legacy.workspace.user.activeFundingTerms;
    delete legacy.workspace.user.activeFundingOrderIds;
    await repo.saveUser(legacy);
    await activatePaidPlan(repo, userId, 'ADVANCED', 19, null, 'renewal');
    const migrated = (await repo.getUserById(userId))!.workspace.user.activeFundingTerms!;
    expect(migrated.map(t => t.orderId)).toEqual([prior, orderB, 'renewal']);
    expect(migrated[1].endMs - migrated[1].startMs).toBe(31 * 86400000);

    // Early reversal before settlement blocks subsequent late settlement from crediting
    const orderEarly = 'ORD-LOW18-EARLY-REV';
    await repo.savePaymentOrder({
      orderId: orderEarly,
      userId,
      plan: 'ENTERPRISE_CUSTOM',
      amountIdr: 649000,
      amountUsd: 59,
      provider: 'midtrans',
      providerRef: null,
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    const sigEarly = crypto
      .createHash('sha512')
      .update(`${orderEarly}200649000.00SB-Mid-server-refund-test`)
      .digest('hex');
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ order_id: orderEarly, transaction_status: 'refund', gross_amount: '649000.00' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    expect(
      (
        await handleMidtransWebhook({
          repo,
          env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
          payload: {
            order_id: orderEarly,
            status_code: '200',
            gross_amount: '649000.00',
            signature_key: sigEarly,
            transaction_status: 'refund'
          }
        })
      ).ok
    ).toBe(true);
    const lateSettle = await handleMidtransWebhook({
      repo,
      env: { MIDTRANS_SERVER_KEY: 'SB-Mid-server-refund-test' },
      payload: {
        order_id: orderEarly,
        status_code: '200',
        gross_amount: '649000.00',
        signature_key: sigEarly,
        transaction_status: 'settlement'
      }
    });
    expect(lateSettle.ok).toBe(false);
    expect((await repo.getUserById(userId))!.plan).toBe('ADVANCED');

    // Stripe payment_intent mapping resolves charge.dispute.created without metadata.order_id on the dispute
    const stripeOrderId = 'ORD-STRIPE-PI-MAP';
    const stripeWhSecret = 'whsec_test_stripe_reversal_secret';
    await repo.savePaymentOrder({
      orderId: stripeOrderId,
      userId,
      plan: 'ENTERPRISE_CUSTOM',
      amountIdr: 649000,
      amountUsd: 59,
      provider: 'stripe',
      providerRef: 'cs_test_1',
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: null,
      createdAt: new Date().toISOString(),
      paidAt: null
    });
    const signStripe = async (bodyObj: unknown) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const rawBody = JSON.stringify(bodyObj);
      const sig = await hmacSha256Hex(stripeWhSecret, `${ts}.${rawBody}`);
      return { rawBody, signatureHeader: `t=${ts},v1=${sig}` };
    };
    const csPaid = await signStripe({
      type: 'checkout.session.completed',
      data: {
        object: {
          payment_status: 'paid',
          client_reference_id: stripeOrderId,
          payment_intent: 'pi_reversal_lookup_1',
          currency: 'usd',
          amount_total: 5900
        }
      }
    });
    expect(
      (
        await handleStripeWebhook({
          repo,
          env: { STRIPE_WEBHOOK_SECRET: stripeWhSecret },
          rawBody: csPaid.rawBody,
          signatureHeader: csPaid.signatureHeader
        })
      ).ok
    ).toBe(true);
    expect((await repo.getUserById(userId))!.plan).toBe('ENTERPRISE_CUSTOM');

    const disputeEvt = await signStripe({
      type: 'charge.dispute.created',
      data: {
        object: {
          id: 'dp_1',
          payment_intent: 'pi_reversal_lookup_1',
          metadata: {}
        }
      }
    });
    expect(
      (
        await handleStripeWebhook({
          repo,
          env: { STRIPE_WEBHOOK_SECRET: stripeWhSecret },
          rawBody: disputeEvt.rawBody,
          signatureHeader: disputeEvt.signatureHeader
        })
      ).ok
    ).toBe(true);
    expect((await repo.getUserById(userId))!.plan).toBe('FREE');
    fetchSpy.mockRestore();
  });

  it('DB-10/DB-16 + LOW-38 + LOW-27/29/30: SQLite adapter undefined guard, scheduler lateness window, media daemon hardening', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voution-audit-low-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    // DB-16: SqliteD1Adapter rejects undefined bind parameters (D1 parity)
    const dbFile = path.join(tmpDir, 'test.sqlite');
    const sqliteAdapter = createFileSqliteD1Adapter(dbFile);
    cleanups.push(() => sqliteAdapter.checkpointAndClose());
    expect(() => sqliteAdapter.db.prepare('SELECT ?').bind(undefined)).toThrow(TypeError);

    // LOW-38: scheduler marks severely overdue posts beyond MAX_SCHEDULE_LATENESS_HOURS as FAILED
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db, 'audit_low_info_test_key_32_chars_ok');
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: 'audit_low_info_test_key_32_chars_ok' });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Late Sched', email: 'late@voution.test', password: 'StrongPassword123!' }
    });
    const uid = reg.json().user.userId as number;
    const bid = reg.json().primaryBlogId as number;
    const owner = (await repo.getUserById(uid))!;
    owner.workspace.plannerPosts.push({
      id: 'post_very_overdue',
      blogId: bid,
      text: 'Missed during long outage',
      scheduledAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
      status: 'SCHEDULED',
      networks: ['instagram'],
      media: [],
      firstComment: '',
      notes: '',
      createdVia: 'session',
      lastEditedVia: 'session'
    });
    await repo.saveUser(owner);

    const claim = await repo.claimScheduledPost('post_very_overdue', 120, uid);
    expect(claim).toBeTruthy();
    await repo.finalizeScheduledPost('post_very_overdue', claim!, 'RECONCILE_HOLD');
    await repo.saveUser((await repo.getUserById(uid))!);
    const headers = { cookie: extractCookie(reg.headers['set-cookie']), origin: 'https://voution.com' };
    const listing = await app.inject({ method: 'GET', url: `/api/v2/planner/posts?blogId=${bid}`, headers });
    expect(listing.json().data.find((p: any) => p.id === 'post_very_overdue').publishHold.code).toBe('RECONCILE_HOLD');
    const patch = (payload: Record<string, unknown>) => app.inject({
      method: 'PATCH', url: '/api/v2/planner/posts/post_very_overdue', headers, payload
    });
    expect((await patch({ scheduledAt: new Date().toISOString() })).statusCode).toBe(409);
    expect((await patch({ status: 'DRAFT', confirmedAbsent: true })).statusCode).toBe(200);
    expect(await repo.listReconciliationHolds(uid)).toEqual([]);
    const draft = (await repo.getUserById(uid))!;
    const post = draft.workspace.plannerPosts.find(p => p.id === 'post_very_overdue')!;
    expect(post.status).toBe('DRAFT');
    post.status = 'SCHEDULED';
    await repo.saveUser(draft);

    const tick = await runScheduledJobs(repo, { MAX_SCHEDULE_LATENESS_HOURS: '24' });
    expect(tick.failedCount).toBeGreaterThanOrEqual(1);
    const updatedOwner = (await repo.getUserById(uid))!;
    const overduePost = updatedOwner.workspace.plannerPosts.find((p) => p.id === 'post_very_overdue')!;
    expect(overduePost.status).toBe('FAILED');
    expect(overduePost.notes).toMatch(/Missed scheduled window/i);

    // LOW-27 / LOW-29 / LOW-30 / LOW-17 on media daemon
    const mediaRoot = path.join(tmpDir, 'media');
    const secret = 'media_secret_primary_32_chars_ok!!';
    const uploadSecret = 'media_upload_token_key_32_chars_ok';
    const media = createVoutioMediaServer({
      mediaRoot,
      secret,
      uploadTokenSecret: uploadSecret,
      disableFfmpeg: true
    });
    await new Promise<void>((resolve) => media.server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => media.stop());
    const port = (media.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    // LOW-27: malformed percent-encoding returns 400 (not 500)
    const badPct = await fetch(`${base}/m/%E0%A4%A/thumb.jpg`);
    expect(badPct.status).toBe(400);

    // LOW-29: unauthenticated /health omits telemetry; authenticated returns full telemetry
    const pubH = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    expect(pubH).toEqual({ ok: true, service: 'voutio-media' });
    const privH = (await (
      await fetch(`${base}/health`, { headers: { 'X-Voutio-Media-Secret': secret } })
    ).json()) as Record<string, unknown>;
    expect(typeof privH.usedBytes).toBe('number');
    expect(typeof privH.uptimeSec).toBe('number');

    // LOW-30: a real valid upload token succeeds via X-Upload-Token header and is rejected in query string
    const pdfPayload = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n');
    const validUploadId = 'vmp_test123456';
    const initMp = await fetch(`${base}/internal/multipart/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Voutio-Media-Secret': secret
      },
      body: JSON.stringify({
        uploadId: validUploadId,
        mimeType: 'application/pdf',
        totalBytes: pdfPayload.length
      })
    });
    expect(initMp.status).toBe(200);
    const tokenPayloadB64 = Buffer.from(
      JSON.stringify({
        id: 'med_validtoken01',
        uploadId: validUploadId,
        mimeType: 'application/pdf',
        totalBytes: pdfPayload.length,
        exp: Date.now() + 600_000
      })
    ).toString('base64url');
    const tokenSig = crypto
      .createHmac('sha256', uploadSecret)
      .update(`voutio-r2-mp:${tokenPayloadB64}`)
      .digest('hex');
    const validUploadToken = `${tokenPayloadB64}.${tokenSig}`;

    const qsUpload = await fetch(
      `${base}/multipart/${validUploadId}/part/1?uploadToken=${encodeURIComponent(validUploadToken)}`,
      {
        method: 'PUT',
        body: pdfPayload
      }
    );
    expect(qsUpload.status).toBe(401);

    const hdrUpload = await fetch(`${base}/multipart/${validUploadId}/part/1`, {
      method: 'PUT',
      headers: { 'X-Upload-Token': validUploadToken },
      body: pdfPayload
    });
    expect(hdrUpload.status).toBe(200);
    const part = (await hdrUpload.json()).data;
    const complete = () => fetch(`${base}/internal/multipart/${validUploadId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Voutio-Media-Secret': secret },
      body: JSON.stringify({
        id: 'med_validtoken01', userId: 1, blogId: 2, mimeType: 'application/pdf',
        totalBytes: pdfPayload.length, parts: [part]
      })
    });
    const [first, second] = await Promise.all([complete(), complete()]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const result = await first.json();
    expect(await second.json()).toEqual(result);
    expect(await (await complete()).json()).toEqual(result);
  });
});
