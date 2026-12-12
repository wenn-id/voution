import { mockPublicHttps } from './mockPublicHttps.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { exchangeOAuthCallback } from '../services/oauthFlow.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { verifyLiveWebsiteTracker } from '../services/socialSync.js';
import { ensureFreshOAuthCredential, resolveInstagramGraphContext } from '../services/socialTransport.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { D1DatabaseLike, D1PreparedStatementLike, NetworkKey } from '../types.js';
import workerEntry from '../../worker/index.js';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

function createSqliteD1Adapter(): {
  db: D1DatabaseLike;
  raw: DatabaseSync;
  executedSql: string[];
} {
  const raw = new DatabaseSync(':memory:');
  const executedSql: string[] = [];

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      executedSql.push(this.sql);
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
      executedSql.push(query);
      raw.exec(query);
      return { ok: true };
    }
  };

  return { db, raw, executedSql };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Issues #26-#31 Final Hardening, Modularity & Scale Suite', () => {
  it('#27: exercises Cloudflare Worker fetch end-to-end with real SQLite D1 and OAuth callback + refresh contracts', async () => {
    const { db } = createSqliteD1Adapter();
    const env = {
      DB: db,
      PUBLIC_APP_URL: 'https://beeloftmetric.biz.id',
      APP_ENCRYPTION_KEY: 'worker-d1-test-encryption-key-256bit',
      X_CLIENT_ID: 'x-client-id',
      X_CLIENT_SECRET: 'x-client-secret'
    };

    // 1. Unauthenticated readiness returns minimal status (no internal infra leak)
    const readinessRes = await workerEntry.fetch(
      new Request('https://beeloftmetric.biz.id/api/v2/system/readiness'),
      env
    );
    expect(readinessRes.status).toBe(200);
    const readiness = (await readinessRes.json()) as {
      ok: boolean;
      domain: string;
      d1Bound?: boolean;
      storageDriver?: string;
    };
    expect(readiness.ok).toBe(true);
    expect(readiness.domain).toBe('voution.com');
    expect(readiness.d1Bound).toBeUndefined();
    expect(readiness.storageDriver).toBeUndefined();

    const regRes = await workerEntry.fetch(
      new Request('https://beeloftmetric.biz.id/api/v2/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Edge D1 User',
          email: 'edge-d1@example.com',
          password: 'Password123!'
        })
      }),
      env
    );
    expect(regRes.status).toBe(200);
    const regBody = (await regRes.json()) as { user: { userId: number }; primaryBlogId: number };
    const cookie = (regRes.headers.get('set-cookie') || '').split(';')[0];

    const meRes = await workerEntry.fetch(
      new Request('https://beeloftmetric.biz.id/api/user/settings', {
        headers: { Cookie: cookie }
      }),
      env
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get('x-content-type-options')).toBe('nosniff');
    const meBody = (await meRes.json()) as { email: string };
    expect(meBody.email).toBe('edge-d1@example.com');

    // 2. OAuth callback exchange & token auto-refresh contract against real D1 repository
    const repo = new D1PlatformRepository(db, { encryptionKey: env.APP_ENCRYPTION_KEY });
    await repo.saveOAuthState({
      state: 'oas_x_contract_1',
      userId: regBody.user.userId,
      blogId: regBody.primaryBlogId,
      network: 'twitter',
      codeVerifier: 'pkce-verifier-123',
      redirectOrigin: 'https://beeloftmetric.biz.id',
      createdAt: new Date().toISOString()
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.twitter.com/2/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'x-token-fresh-1',
            refresh_token: 'x-refresh-1',
            expires_in: 60
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('api.twitter.com/2/users/me')) {
        return new Response(
          JSON.stringify({
            data: { id: 'x-uid-1', username: 'beeloft_x', public_metrics: { followers_count: 420 } }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const authOwner = (await repo.getUserById(regBody.user.userId))!;
    const cbResult = await exchangeOAuthCallback({
      repo,
      env,
      network: 'twitter',
      code: 'auth-code-xyz',
      state: 'oas_x_contract_1',
      authenticatedUser: authOwner
    });
    expect('error' in cbResult).toBe(false);
    if (!('error' in cbResult)) {
      expect(cbResult.accountHandle).toBe('@beeloft_x');
    }

    const storedCred = await repo.getOAuthCredential(regBody.primaryBlogId, 'twitter');
    expect(storedCred?.accessToken).toBe('x-token-fresh-1');

    // Force imminent expiry and verify ensureFreshOAuthCredential refreshes & persists new token
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'x-token-refreshed-2',
          refresh_token: 'x-refresh-2',
          expires_in: 7200
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const refreshed = await ensureFreshOAuthCredential({
      repo,
      env,
      cred: {
        ...storedCred!,
        expiresAt: new Date(Date.now() + 30_000).toISOString()
      }
    });
    expect(refreshed.accessToken).toBe('x-token-refreshed-2');
    const persistedAfterRefresh = await repo.getOAuthCredential(regBody.primaryBlogId, 'twitter');
    expect(persistedAfterRefresh?.accessToken).toBe('x-token-refreshed-2');
  });

  it('#28 & #29: removes dead Pages Functions and unused ocean image, and splits social services cleanly', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'functions'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'public/_routes.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'src/assets/images/landing-ocean.webp'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'docs/index.html'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'docs/assets'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'src/services/browserApi.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/routes/core.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/routes/extras.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'server/seed.ts'))).toBe(false);

    // Focused domain modules exist and share the canonical Instagram graph context helper
    expect(fs.existsSync(path.join(root, 'server/services/socialTransport.ts'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'server/services/oauthFlow.ts'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'server/services/socialSync.ts'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'server/services/socialPublish.ts'))).toBe(true);
    expect(typeof publishPostToConnectedNetworks).toBe('function');

    const directCtx = resolveInstagramGraphContext({
      blogId: 1,
      userId: 1,
      network: 'instagram',
      accessToken: 'igdirect:tok_123',
      refreshToken: null,
      expiresAt: null,
      accountId: '999',
      accountHandle: '@ig',
      updatedAt: new Date().toISOString()
    });
    expect(directCtx.isDirectIg).toBe(true);
    expect(directCtx.graphBase).toBe('https://graph.instagram.com/v25.0');
    expect(directCtx.targetNode).toBe('me');
    expect(directCtx.rawToken).toBe('tok_123');
  });

  it('#30: validates HTTP 3xx redirect targets against SSRF rules in verifyLiveWebsiteTracker', async () => {
    // 1. Redirect to localhost is rejected without following
    mockPublicHttps();
    const fetchLocalSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:8080/internal' }
      })
    );
    const localRes = await verifyLiveWebsiteTracker({
      rawUrl: 'https://public-brand.example',
      trackingKey: 'bm_trk_abc'
    });
    expect(localRes.reachable).toBe(false);
    expect(localRes.error).toContain('SSRF');
    expect(fetchLocalSpy).toHaveBeenCalledTimes(1);

    // 2. Redirect to cloud metadata IP is rejected without following
    vi.restoreAllMocks();
    mockPublicHttps();
    const fetchMetaSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 301,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' }
      })
    );
    const metaRes = await verifyLiveWebsiteTracker({
      rawUrl: 'https://public-brand.example',
      trackingKey: 'bm_trk_abc'
    });
    expect(metaRes.reachable).toBe(false);
    expect(metaRes.error).toContain('SSRF');
    expect(fetchMetaSpy).toHaveBeenCalledTimes(1);

    // 3. Safe public HTTPS redirect (1 hop) is followed and verified
    vi.restoreAllMocks();
    mockPublicHttps();
    const fetchSafeSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { Location: 'https://www.public-brand.example/home' }
        })
      )
      .mockResolvedValueOnce(
        new Response(
          '<html><head><title>Brand Live</title></head><body><script src="https://beeloftmetric.biz.id/tracker.js" data-key="bm_trk_abc"></script></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        )
      );
    const safeRes = await verifyLiveWebsiteTracker({
      rawUrl: 'https://public-brand.example',
      trackingKey: 'bm_trk_abc'
    });
    expect(safeRes.reachable).toBe(true);
    expect(safeRes.domain).toBe('www.public-brand.example');
    expect(safeRes.trackerDetected).toBe(true);
    expect(safeRes.keyMatched).toBe(true);
    expect(fetchSafeSpy).toHaveBeenCalledTimes(2);
  });

  it('#31: batches oauth_credentials lookup into 1 SQL query on GET /api/v2/settings/brands/connections', async () => {
    const { db, executedSql } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/v2/auth/register',
        payload: { name: 'Batch Owner', email: 'batch@example.com', password: 'Password123!' }
      });
      expect(regRes.statusCode).toBe(200);
      const cookie = extractCookieHeader(regRes.headers['set-cookie']);
      const userId = Number(regRes.json().user.userId);
      const blogId = Number(regRes.json().primaryBlogId);

      // Connect 8 social/ad networks with real stored credentials
      const networks: NetworkKey[] = [
        'instagram',
        'facebook',
        'tiktok',
        'youtube',
        'linkedin',
        'twitter',
        'threads',
        'bluesky'
      ];
      const userRow = (await repo.getUserById(userId))!;
      for (const net of networks) {
        userRow.workspace.brands[0].connections[net].connected = true;
        userRow.workspace.brands[0].connections[net].accountHandle = `@${net}_acct`;
        await repo.saveOAuthCredential({
          blogId,
          userId,
          network: net,
          accessToken: `tok_${net}`,
          refreshToken: null,
          expiresAt: null,
          accountId: `acc_${net}`,
          accountHandle: `@${net}_acct`,
          updatedAt: new Date().toISOString()
        });
      }
      await repo.saveUser(userRow);

      // Reset SQL counter and execute connections endpoint
      executedSql.length = 0;
      const connRes = await app.inject({
        method: 'GET',
        url: `/api/v2/settings/brands/connections?blogId=${blogId}`,
        headers: { cookie }
      });
      expect(connRes.statusCode).toBe(200);

      const oauthQueries = executedSql.filter((sql) => /\boauth_credentials\b/i.test(sql));
      expect(oauthQueries).toHaveLength(1);

      const items = connRes.json().data as Array<{ network: NetworkKey; verified: boolean }>;
      for (const net of networks) {
        const entry = items.find((i) => i.network === net);
        expect(entry?.verified).toBe(true);
      }
    } finally {
      await app.close();
    }
  });
});
