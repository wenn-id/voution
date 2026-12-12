import { validWorkspaceBody, requestLimit } from './security/requestBounds.js';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cors, { type FastifyCorsOptionsDelegateCallback } from '@fastify/cors';
import cookie from '@fastify/cookie';
import { getCanonicalHostRedirect, rewriteSpaHtmlForRoute } from './cloudflare/seoHtml.js';
import { resolveBrandOrigin } from './config/brand.js';
import {
  DEFAULT_CONTENT_SECURITY_POLICY,
  enforceGlobalCookieCsrf,
  getTurnstileConfig,
  isAllowedMutationContentType,
  isTrustedOrigin,
  isTrustedProxyAddress,
  isUnsafeHttpMethod,
  JSON_STRUCTURED_SUFFIX_HEADER_RE,
  resolveTrustedHostOrigin
} from './security/authGuard.js';
import { isBinaryHttpPayload } from './services/media.js';
import { isRedirectHttpPayload, registerProductionExtraRoutes } from './routes/productionExtras.js';
import { registerProductionCoreRoutes } from './routes/productionCore.js';
import { NodeFilePlatformRepository } from './storage/nodeFileRepository.js';
import {
  TransientServiceError,
  WorkspaceConflictError,
  type CookieOptions,
  type EdgeEnv,
  type PlatformRepository,
  type RouteHandler,
  type RouteRegistry,
  type RouteReply
} from './types.js';

export function envFromNodeProcess(overrides?: EdgeEnv): EdgeEnv {
  const p = (process.env ?? {}) as Record<string, string | undefined>;
  return {
    PUBLIC_APP_URL: p.PUBLIC_APP_URL,
    NODE_ENV: p.NODE_ENV,
    ALLOW_LOCAL_ORIGINS: p.ALLOW_LOCAL_ORIGINS,
    TRUSTED_PROXY_IPS: p.TRUSTED_PROXY_IPS,
    TRUST_CF_CONNECTING_IP: p.TRUST_CF_CONNECTING_IP,
    MEDIA_SERVER_URL: p.MEDIA_SERVER_URL,
    MEDIA_SERVER_SECRET: p.MEDIA_SERVER_SECRET,
    MEDIA_UPLOAD_TOKEN_SECRET: p.MEDIA_UPLOAD_TOKEN_SECRET,
    ENABLE_WORKER_CRON: p.ENABLE_WORKER_CRON,
    MAX_SCHEDULE_LATENESS_HOURS: p.MAX_SCHEDULE_LATENESS_HOURS,
    ALLOW_EPHEMERAL_MEMORY_FALLBACK: p.ALLOW_EPHEMERAL_MEMORY_FALLBACK,
    ADMIN_BOOTSTRAP_TOKEN: p.ADMIN_BOOTSTRAP_TOKEN,
    APP_ENCRYPTION_KEY: p.APP_ENCRYPTION_KEY,
    APP_ENCRYPTION_KEY_PREVIOUS: p.APP_ENCRYPTION_KEY_PREVIOUS,
    META_APP_ID: p.META_APP_ID,
    META_APP_SECRET: p.META_APP_SECRET,
    META_IG_CONFIG_ID: p.META_IG_CONFIG_ID,
    FACEBOOK_LOGIN_APP_ID: p.FACEBOOK_LOGIN_APP_ID,
    FACEBOOK_LOGIN_APP_SECRET: p.FACEBOOK_LOGIN_APP_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: p.META_WEBHOOK_VERIFY_TOKEN,
    META_GRAPH_API_VERSION: p.META_GRAPH_API_VERSION,
    INSTAGRAM_GRAPH_API_VERSION: p.INSTAGRAM_GRAPH_API_VERSION,
    TIKTOK_CLIENT_KEY: p.TIKTOK_CLIENT_KEY,
    TIKTOK_CLIENT_SECRET: p.TIKTOK_CLIENT_SECRET,
    TIKTOK_ADS_APP_ID: p.TIKTOK_ADS_APP_ID,
    TIKTOK_ADS_APP_SECRET: p.TIKTOK_ADS_APP_SECRET,
    GOOGLE_CLIENT_ID: p.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: p.GOOGLE_CLIENT_SECRET,
    GOOGLE_ADS_DEVELOPER_TOKEN: p.GOOGLE_ADS_DEVELOPER_TOKEN,
    GOOGLE_ADS_LOGIN_CUSTOMER_ID: p.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
    GOOGLE_ADS_API_VERSION: p.GOOGLE_ADS_API_VERSION,
    X_CLIENT_ID: p.X_CLIENT_ID,
    X_CLIENT_SECRET: p.X_CLIENT_SECRET,
    LINKEDIN_CLIENT_ID: p.LINKEDIN_CLIENT_ID,
    LINKEDIN_CLIENT_SECRET: p.LINKEDIN_CLIENT_SECRET,
    LINKEDIN_COMMUNITY_CLIENT_ID: p.LINKEDIN_COMMUNITY_CLIENT_ID,
    LINKEDIN_COMMUNITY_CLIENT_SECRET: p.LINKEDIN_COMMUNITY_CLIENT_SECRET,
    LINKEDIN_API_VERSION: p.LINKEDIN_API_VERSION,
    INSTAGRAM_APP_ID: p.INSTAGRAM_APP_ID,
    INSTAGRAM_APP_SECRET: p.INSTAGRAM_APP_SECRET,
    THREADS_APP_ID: p.THREADS_APP_ID,
    THREADS_APP_SECRET: p.THREADS_APP_SECRET,
    PINTEREST_APP_ID: p.PINTEREST_APP_ID,
    PINTEREST_APP_SECRET: p.PINTEREST_APP_SECRET,
    TWITCH_CLIENT_ID: p.TWITCH_CLIENT_ID,
    TWITCH_CLIENT_SECRET: p.TWITCH_CLIENT_SECRET,
    GITHUB_CLIENT_ID: p.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: p.GITHUB_CLIENT_SECRET,
    YOUTUBE_API_KEY: p.YOUTUBE_API_KEY,
    GEMINI_API_KEY: p.GEMINI_API_KEY,
    GEMINI_MODEL: p.GEMINI_MODEL,
    OPENAI_API_KEY: p.OPENAI_API_KEY,
    OPENAI_BASE_URL: p.OPENAI_BASE_URL,
    OPENAI_MODEL: p.OPENAI_MODEL,
    OPENAI_REASONING_EFFORT: p.OPENAI_REASONING_EFFORT,
    RESEND_API_KEY: p.RESEND_API_KEY,
    MAILCHANNELS_API_KEY: p.MAILCHANNELS_API_KEY,
    SMTP_RELAY_URL: p.SMTP_RELAY_URL,
    EMAIL_FROM: p.EMAIL_FROM,
    MIDTRANS_SERVER_KEY: p.MIDTRANS_SERVER_KEY,
    MIDTRANS_CLIENT_KEY: p.MIDTRANS_CLIENT_KEY,
    MIDTRANS_IS_PRODUCTION: p.MIDTRANS_IS_PRODUCTION,
    STRIPE_SECRET_KEY: p.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: p.STRIPE_WEBHOOK_SECRET,
    TURNSTILE_SITE_KEY: p.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: p.TURNSTILE_SECRET_KEY,
    TURNSTILE_HOSTNAMES: p.TURNSTILE_HOSTNAMES,
    APP_REVISION: p.APP_REVISION,
    ...overrides
  };
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8'
};

function isBackendPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/mcp' ||
    pathname.startsWith('/.well-known/oauth-') ||
    pathname === '/.well-known/openid-configuration' ||
    pathname === '/oauth/authorize' ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke' ||
    pathname === '/s' ||
    pathname.startsWith('/s/') ||
    pathname === '/p' ||
    pathname === '/tracker.js'
  );
}

export interface BuildAppOptions {
  /** Directory containing Vite production build (`index.html`, `assets/`, etc.) for standalone VPS serving. */
  serveSpaDistDir?: string;
}

export async function buildApp(
  repo: PlatformRepository = new NodeFilePlatformRepository(),
  envOverride?: EdgeEnv,
  options?: BuildAppOptions
): Promise<FastifyInstance> {
  const mergedEnv = envFromNodeProcess(envOverride);
  if (getTurnstileConfig(mergedEnv).misconfigured) {
    throw new Error('Configure TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY together.');
  }
  await repo.ensureReady();

  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024
  });

  await app.register(cors, (): FastifyCorsOptionsDelegateCallback => (req, cb) => {
    const pathOnly = (req.url || '').split('?')[0];
    if (
      pathOnly === '/s/collect' ||
      pathOnly === '/tracker.js' ||
      pathOnly === '/api/v2/openapi.json' ||
      pathOnly.startsWith('/.well-known/oauth-') ||
      pathOnly === '/.well-known/openid-configuration' ||
      pathOnly === '/oauth/register' ||
      pathOnly === '/oauth/token' ||
      pathOnly === '/oauth/revoke'
    ) {
      // Public tracker and OAuth 2.1 discovery/token endpoints never rely on browser cookies.
      cb(null, {
        origin: '*',
        credentials: false,
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'MCP-Protocol-Version'],
        exposedHeaders: ['Retry-After', 'WWW-Authenticate']
      });
      return;
    }
    cb(null, {
      credentials: true,
      origin(origin, originCb) {
        if (!origin) {
          originCb(null, true);
          return;
        }
        originCb(null, isTrustedOrigin(origin, mergedEnv));
      }
    });
  });
  await app.register(cookie);

  const redactLogMessage = (raw: string): string =>
    raw
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
      .replace(/((?:token|secret|password|api_?key|authorization|cookie)\s*[=:]\s*)[^\s&;,]+/gi, '$1[REDACTED]')
      .slice(0, 400);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof WorkspaceConflictError) {
      return reply.code(409).send({ error: err.message });
    }
    if (err instanceof TransientServiceError) {
      return reply.code(503).send({ code: err.code, error: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode || 500;
    if (status >= 500) {
      const routeTemplate =
        req.routeOptions && typeof req.routeOptions.url === 'string' && req.routeOptions.url
          ? req.routeOptions.url
          : '/unmatched';
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'http_unhandled_error',
          method: req.method,
          path: routeTemplate,
          status,
          errorName: err instanceof Error ? err.name : 'Error',
          message: redactLogMessage(err instanceof Error ? err.message : String(err))
        })
      );
    }
    return reply.code(status).send({
      error: status >= 500 ? 'Internal server error.' : (err as Error).message
    });
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (!reply.getHeader('x-content-type-options')) {
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (!reply.getHeader('referrer-policy')) {
      reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (!reply.getHeader('permissions-policy')) {
      reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    if (!reply.getHeader('x-frame-options')) {
      reply.header('X-Frame-Options', 'SAMEORIGIN');
    }
    if (!reply.getHeader('content-security-policy')) {
      reply.header('Content-Security-Policy', DEFAULT_CONTENT_SECURITY_POLICY);
    }
    const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (xfProto === 'https' && !reply.getHeader('strict-transport-security')) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    return payload;
  });

  // Preserve raw binary chunks for Cloudflare R2 multipart part uploads
  app.addContentTypeParser(
    ['application/octet-stream', 'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf'],
    { parseAs: 'buffer' },
    (req, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      (req as unknown as { rawBytes?: Uint8Array }).rawBytes = view;
      done(null, view);
    }
  );

  // Support OAuth 2.1 application/x-www-form-urlencoded POST bodies (/oauth/token, /oauth/revoke)
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (req, body, done) => {
      const raw = typeof body === 'string' ? body : body.toString('utf-8');
      (req as unknown as { rawBody?: string }).rawBody = raw;
      const parsed: Record<string, string> = {};
      if (raw) {
        new URLSearchParams(raw).forEach((v, k) => {
          parsed[k] = v;
        });
      }
      done(null, parsed);
    }
  );

  // Preserve raw JSON body string for Stripe / Meta HMAC webhook verification and align
  // application/*+json parsing with isAllowedMutationContentType and Cloudflare Edge Worker.
  // Register exact 'application/json' to override Fastify's built-in parser AND regex for '+json'.
  const parseJsonBody: Parameters<typeof app.addContentTypeParser<string>>[2] = (req, body, done) => {
    const raw = typeof body === 'string' ? body : String(body);
    (req as unknown as { rawBody?: string }).rawBody = raw;
    if (!raw) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      const badJsonErr = new Error('Invalid JSON request body.') as Error & { statusCode: number };
      badJsonErr.statusCode = 400;
      done(badJsonErr, undefined);
    }
  };
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parseJsonBody);
  app.addContentTypeParser(JSON_STRUCTURED_SUFFIX_HEADER_RE, { parseAs: 'string' }, parseJsonBody);

  const bindMethod = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    handler: RouteHandler
  ) => {
    app[method](path, { bodyLimit: requestLimit(path) }, async (fReq, fReply) => {
      const headersObj: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(fReq.headers)) {
        headersObj[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }

      const trustedOrigin = resolveTrustedHostOrigin(headersObj, mergedEnv);

      const replyAdapter: RouteReply = {
        code(s: number) {
          fReply.code(s);
          return replyAdapter;
        },
        header(k: string, v: string) {
          fReply.header(k, v);
          return replyAdapter;
        },
        setCookie(name: string, val: string, opts?: CookieOptions) {
          fReply.setCookie(name, val, {
            path: opts?.path || '/',
            httpOnly: opts?.httpOnly ?? false,
            sameSite: opts?.sameSite || 'lax',
            secure: opts?.secure ?? false,
            maxAge: opts?.maxAge
          });
          return replyAdapter;
        },
        clearCookie(name: string, opts?: CookieOptions) {
          fReply.clearCookie(name, {
            path: opts?.path || '/',
            httpOnly: opts?.httpOnly ?? false,
            sameSite: opts?.sameSite || 'lax',
            secure: opts?.secure ?? false
          });
          return replyAdapter;
        }
      };

      const pathOnly = (fReq.url || path).split('?')[0];
      const upperMethod = method.toUpperCase();
      if (
        isUnsafeHttpMethod(upperMethod) &&
        !isAllowedMutationContentType(pathOnly, headersObj['content-type'])
      ) {
        return fReply.code(415).send({
          code: 'UNSUPPORTED_MEDIA_TYPE',
          error: 'Unsupported Content-Type for this endpoint. Use application/json.'
        });
      }

      const routeReq = {
        method: upperMethod,
        url: pathOnly,
        body: fReq.body,
        rawBody: (fReq as unknown as { rawBody?: string }).rawBody,
        rawBytes: (fReq as unknown as { rawBytes?: Uint8Array }).rawBytes,
        query: fReq.query,
        params: fReq.params,
        headers: headersObj,
        cookies: fReq.cookies,
        ip: fReq.ip,
        isTrustedProxy: isTrustedProxyAddress(fReq.ip, mergedEnv),
        countryCode: headersObj['cf-ipcountry'],
        origin: trustedOrigin,
        env: mergedEnv
      };

      const csrfDenied = enforceGlobalCookieCsrf(routeReq, replyAdapter, pathOnly);
      if (csrfDenied) {
        return fReply.code(403).send(csrfDenied);
      }

      if (!validWorkspaceBody(path, routeReq.body)) {
        return fReply.code(400).send({ error: 'Invalid field type, value or collection size.' });
      }
      const res = await handler(routeReq, replyAdapter);

      if (isRedirectHttpPayload(res)) {
        return fReply.redirect(res.__redirectUrl, 302);
      }
      if (isBinaryHttpPayload(res)) {
        if (!fReply.getHeader('content-type') && res.contentType) {
          fReply.header('Content-Type', res.contentType);
        }
        if (!fReply.getHeader('cache-control') && res.cacheControl) {
          fReply.header('Cache-Control', res.cacheControl);
        }
        return fReply.send(res.stream ?? Buffer.from(res.bytes!));
      }
      return res;
    });
  };

  const registry: RouteRegistry = {
    get: (p, h) => bindMethod('get', p, h),
    post: (p, h) => bindMethod('post', p, h),
    put: (p, h) => bindMethod('put', p, h),
    patch: (p, h) => bindMethod('patch', p, h),
    delete: (p, h) => bindMethod('delete', p, h)
  };

  registerProductionCoreRoutes(registry, repo);
  registerProductionExtraRoutes(registry, repo);

  if (options?.serveSpaDistDir) {
    const distRoot = path.resolve(options.serveSpaDistDir);
    const indexPath = path.join(distRoot, 'index.html');
    if (fs.existsSync(indexPath)) {
      const rawIndexHtml = fs.readFileSync(indexPath, 'utf8');
      const canonicalOrigin = resolveBrandOrigin(mergedEnv);

      app.setNotFoundHandler(async (fReq, fReply) => {
        const rawUrl = fReq.url || '/';
        const qIdx = rawUrl.indexOf('?');
        const rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const querySuffix = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

        if (isBackendPath(rawPath) || (fReq.method !== 'GET' && fReq.method !== 'HEAD')) {
          return fReply.code(404).send({ error: `Endpoint not found: ${fReq.method} ${rawPath}` });
        }

        const hostHeader = String(fReq.headers.host || '').trim();
        const protoHeader =
          String(fReq.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'
            ? 'https'
            : 'http';
        if (hostHeader) {
          const redirectTarget = getCanonicalHostRedirect(
            `${protoHeader}://${hostHeader}${rawPath}${querySuffix}`,
            canonicalOrigin
          );
          if (redirectTarget) {
            return fReply.code(301).header('Location', redirectTarget).send();
          }
        }

        // Serve static files from dist/ with strict path containment (never dotfiles or traversal).
        let decodedPath: string;
        try {
          decodedPath = decodeURIComponent(rawPath);
        } catch {
          return fReply.code(400).send({ error: 'Malformed percent-encoded URL path.' });
        }
        if (decodedPath !== '/' && !decodedPath.includes('\0')) {
          const rel = decodedPath.replace(/^\/+/, '');
          const segments = rel.split('/');
          const safeSegments = segments.every((seg) => seg && seg !== '.' && seg !== '..' && !seg.startsWith('.'));
          if (safeSegments) {
            const candidate = path.resolve(distRoot, rel);
            if (candidate.startsWith(distRoot + path.sep) && fs.existsSync(candidate)) {
              const stat = fs.statSync(candidate);
              if (stat.isFile()) {
                const ext = path.extname(candidate).toLowerCase();
                const mime = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
                const cacheControl = rawPath.startsWith('/assets/')
                  ? 'public, max-age=31536000, immutable'
                  : 'public, max-age=3600';
                fReply.header('Content-Type', mime);
                fReply.header('Cache-Control', cacheControl);
                if (fReq.method === 'HEAD') return fReply.code(200).send();
                return fReply.code(200).send(fs.readFileSync(candidate));
              }
            }
          }
        }

        // Never return 200 HTML for missing hashed JS/CSS bundle files.
        if (rawPath.startsWith('/assets/')) {
          return fReply.code(404).send({ error: 'Static asset not found.' });
        }

        const { html, meta } = rewriteSpaHtmlForRoute(rawIndexHtml, rawPath, canonicalOrigin);
        if (!meta.indexable) {
          fReply.header('X-Robots-Tag', 'noindex, nofollow');
        }
        fReply.header('Content-Type', 'text/html; charset=utf-8');
        fReply.header('Cache-Control', 'no-cache');
        if (fReq.method === 'HEAD') return fReply.code(200).send();
        return fReply.code(200).send(html);
      });
    }
  }

  return app;
}
