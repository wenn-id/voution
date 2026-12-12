import { validWorkspaceBody, requestLimit } from '../security/requestBounds.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  DEFAULT_CONTENT_SECURITY_POLICY,
  enforceGlobalCookieCsrf,
  isAllowedMutationContentType,
  isJsonMediaType,
  isTrustedOrigin,
  isUnsafeHttpMethod,
  normalizeMediaType,
  parseCookieHeader
} from '../security/authGuard.js';
import { isBinaryHttpPayload } from '../services/media.js';
import { isRedirectHttpPayload, registerProductionExtraRoutes } from '../routes/productionExtras.js';
import { registerProductionCoreRoutes } from '../routes/productionCore.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import {
  TransientServiceError,
  WorkspaceConflictError,
  type CookieOptions,
  type D1DatabaseLike,
  type EdgeEnv,
  type PlatformRepository,
  type RouteHandler,
  type RouteRegistry,
  type RouteReply
} from '../types.js';

export class MalformedUriError extends Error {
  readonly statusCode = 400;

  constructor(message = 'Malformed percent-encoded URL path.') {
    super(message);
    this.name = 'MalformedUriError';
  }
}

interface EdgeRouteEntry {
  method: string;
  pattern: string;
  segments: string[];
  literalCount: number;
  handler: RouteHandler;
}

class EdgeRouteMatcher implements RouteRegistry {
  private routes: EdgeRouteEntry[] = [];

  private add(method: string, path: string, handler: RouteHandler): void {
    const segments = path.split('/').filter(Boolean);
    const literalCount = segments.filter((seg) => !seg.startsWith(':')).length;
    const pattern = `/${segments.join('/')}`;
    this.routes.push({ method, pattern, segments, literalCount, handler });
  }

  get(path: string, h: RouteHandler): void {
    this.add('GET', path, h);
  }
  post(path: string, h: RouteHandler): void {
    this.add('POST', path, h);
  }
  put(path: string, h: RouteHandler): void {
    this.add('PUT', path, h);
  }
  patch(path: string, h: RouteHandler): void {
    this.add('PATCH', path, h);
  }
  delete(path: string, h: RouteHandler): void {
    this.add('DELETE', path, h);
  }

  match(
    method: string,
    pathname: string
  ): { handler: RouteHandler; params: Record<string, string>; pattern: string } | null {
    const targetSegs = pathname.split('/').filter(Boolean);
    const decodedSegs: string[] = [];
    for (const seg of targetSegs) {
      try {
        decodedSegs.push(decodeURIComponent(seg));
      } catch {
        throw new MalformedUriError();
      }
    }

    const upper = method.toUpperCase();
    let best: {
      literalCount: number;
      handler: RouteHandler;
      params: Record<string, string>;
      pattern: string;
    } | null = null;

    for (const route of this.routes) {
      if (route.method !== upper) continue;
      if (route.segments.length !== targetSegs.length) continue;

      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < route.segments.length; i += 1) {
        const exp = route.segments[i];
        const act = targetSegs[i];
        if (exp.startsWith(':')) {
          params[exp.slice(1)] = decodedSegs[i];
        } else if (exp !== act) {
          ok = false;
          break;
        }
      }
      if (ok && (!best || route.literalCount > best.literalCount)) {
        best = {
          literalCount: route.literalCount,
          handler: route.handler,
          params,
          pattern: route.pattern
        };
      }
    }

    return best ? { handler: best.handler, params: best.params, pattern: best.pattern } : null;
  }
}

const fallbackMemoryRepo = new MemoryPlatformRepository();
const d1RepoCache = new WeakMap<D1DatabaseLike, D1PlatformRepository>();
const matcherCache = new WeakMap<PlatformRepository, EdgeRouteMatcher>();

export function resolveEdgeRepository(env?: EdgeEnv): PlatformRepository | null {
  if (env?.DB) {
    const requireEncryptionKey = env.ALLOW_EPHEMERAL_MEMORY_FALLBACK !== 'true';
    const previousEncryptionKeys = env.APP_ENCRYPTION_KEY_PREVIOUS
      ? env.APP_ENCRYPTION_KEY_PREVIOUS.split(',').map((k) => k.trim()).filter(Boolean)
      : [];
    let cached = d1RepoCache.get(env.DB);
    if (!cached) {
      cached = new D1PlatformRepository(env.DB, {
        encryptionKey: env.APP_ENCRYPTION_KEY,
        previousEncryptionKeys,
        requireEncryptionKey
      });
      d1RepoCache.set(env.DB, cached);
    } else {
      cached.setPreviousEncryptionKeys(previousEncryptionKeys);
      if (env.APP_ENCRYPTION_KEY) {
        cached.setEncryptionKey(env.APP_ENCRYPTION_KEY);
      }
      cached.setRequireEncryptionKey(requireEncryptionKey);
    }
    return cached;
  }
  if (env?.ALLOW_EPHEMERAL_MEMORY_FALLBACK === 'true') {
    return fallbackMemoryRepo;
  }
  return null;
}

function resolveRouteMatcher(repo: PlatformRepository): EdgeRouteMatcher {
  let cached = matcherCache.get(repo);
  if (!cached) {
    cached = new EdgeRouteMatcher();
    registerProductionCoreRoutes(cached, repo);
    registerProductionExtraRoutes(cached, repo);
    matcherCache.set(repo, cached);
  }
  return cached;
}

export function applySecurityHeaders(headers: Headers, isHttps: boolean): void {
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!headers.has('Permissions-Policy')) {
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  }
  if (!headers.has('X-Frame-Options')) {
    headers.set('X-Frame-Options', 'SAMEORIGIN');
  }
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', DEFAULT_CONTENT_SECURITY_POLICY);
  }
  if (isHttps && !headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function serializeSetCookie(name: string, val: string, opts?: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(val)}`];
  parts.push(`Path=${opts?.path || '/'}`);
  if (opts?.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts?.httpOnly) parts.push('HttpOnly');
  if (opts?.secure) parts.push('Secure');
  const sameSite = opts?.sameSite || 'lax';
  parts.push(`SameSite=${sameSite.charAt(0).toUpperCase() + sameSite.slice(1)}`);
  return parts.join('; ');
}

export async function handleEdgeApiRequest(
  request: Request & { cf?: { country?: string } },
  env?: EdgeEnv
): Promise<Response> {
  const url = new URL(request.url);
  const canonicalPath = `/${url.pathname.split('/').filter(Boolean).join('/')}`;
  const isHttps = url.protocol === 'https:';
  const reqOrigin = request.headers.get('origin');
  const isPublicBeaconForPath = (routePath: string): boolean =>
    routePath === '/s/collect' ||
    routePath === '/tracker.js' ||
    routePath === '/api/v2/openapi.json' ||
    routePath.startsWith('/.well-known/oauth-') ||
    routePath === '/.well-known/openid-configuration' ||
    routePath === '/oauth/register' ||
    routePath === '/oauth/token' ||
    routePath === '/oauth/revoke';
  let activeRoutePath = canonicalPath;

  const applyCorsHeaders = (headers: Headers) => {
    if (isPublicBeaconForPath(activeRoutePath)) {
      headers.set('Access-Control-Allow-Origin', '*');
    } else if (isTrustedOrigin(reqOrigin, env) && reqOrigin) {
      headers.set('Access-Control-Allow-Origin', reqOrigin);
      headers.set('Access-Control-Allow-Credentials', 'true');
      headers.set('Vary', 'Origin');
    }
  };

  if (request.method === 'OPTIONS') {
    const preflightHeaders = new Headers({
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, X-Mc-Auth, Authorization, Stripe-Signature, X-Hub-Signature-256, Mcp-Session-Id, MCP-Protocol-Version, Idempotency-Key, X-Upload-Token',
      'Access-Control-Expose-Headers':
        'Mcp-Session-Id, MCP-Protocol-Version, X-Idempotent-Replay, Accept-Ranges, Content-Range, WWW-Authenticate'
    });
    if (isPublicBeaconForPath(canonicalPath)) {
      preflightHeaders.set('Access-Control-Allow-Origin', '*');
    } else if (isTrustedOrigin(reqOrigin, env) && reqOrigin) {
      preflightHeaders.set('Access-Control-Allow-Origin', reqOrigin);
      preflightHeaders.set('Access-Control-Allow-Credentials', 'true');
      preflightHeaders.set('Vary', 'Origin');
    }
    applySecurityHeaders(preflightHeaders, isHttps);
    return new Response(null, { status: 204, headers: preflightHeaders });
  }

  const isMultipartChunkRoute =
    request.method === 'PUT' &&
    url.pathname.startsWith('/api/v2/media/multipart/') &&
    url.pathname.includes('/part/');

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const maxBytes = requestLimit(url.pathname);
    const declaredLen = Number(request.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      const tooLargeHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applySecurityHeaders(tooLargeHeaders, isHttps);
      return new Response(
        JSON.stringify({ error: `Request payload exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` }),
        { status: 413, headers: tooLargeHeaders }
      );
    }
  }

  const repo = resolveEdgeRepository(env);
  if (!repo) {
    if (request.method === 'GET' && url.pathname === '/tracker.js') {
      const matcher = resolveRouteMatcher(fallbackMemoryRepo);
      const trackerHit = matcher.match('GET', '/tracker.js');
      if (trackerHit) {
        const trackerHeaders = new Headers();
        const trackerReply: RouteReply = {
          code() {
            return trackerReply;
          },
          header(k: string, v: string) {
            trackerHeaders.set(k, v);
            return trackerReply;
          },
          setCookie() {
            return trackerReply;
          },
          clearCookie() {
            return trackerReply;
          }
        };
        const script = await trackerHit.handler(
          { origin: `${url.protocol}//${url.host}`, env },
          trackerReply
        );
        applySecurityHeaders(trackerHeaders, isHttps);
        return new Response(String(script), { status: 200, headers: trackerHeaders });
      }
    }
    const unavailHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
    applySecurityHeaders(unavailHeaders, isHttps);
    return new Response(
      JSON.stringify({
        ok: false,
        d1Bound: false,
        error: 'Cloudflare D1 database binding (DB) is not configured on this Worker deployment.'
      }),
      { status: 503, headers: unavailHeaders }
    );
  }
  const matcher = resolveRouteMatcher(repo);

  let hit: { handler: RouteHandler; params: Record<string, string>; pattern: string } | null;
  try {
    hit = matcher.match(request.method, url.pathname);
  } catch (err) {
    if (err instanceof MalformedUriError || err instanceof URIError) {
      const badReqHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applySecurityHeaders(badReqHeaders, isHttps);
      return new Response(JSON.stringify({ error: 'Malformed percent-encoded URL path.' }), {
        status: 400,
        headers: badReqHeaders
      });
    }
    throw err;
  }

  if (!hit) {
    const notFoundHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
    applySecurityHeaders(notFoundHeaders, isHttps);
    return new Response(
      JSON.stringify({ error: `Endpoint not found: ${request.method} ${url.pathname}` }),
      {
        status: 404,
        headers: notFoundHeaders
      }
    );
  }
  const matchedPath = hit.pattern;
  activeRoutePath = matchedPath;
  const isBeaconOrWebhookRoute =
    matchedPath === '/s/collect' ||
    matchedPath === '/s/session' ||
    matchedPath === '/s' ||
    matchedPath === '/p' ||
    matchedPath.startsWith('/api/v2/webhooks/');

  const headersObj: Record<string, string | undefined> = {};
  request.headers.forEach((v, k) => {
    headersObj[k.toLowerCase()] = v;
  });

  const queryObj: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    queryObj[k] = v;
  });

  let rawBody = '';
  let rawBytes: Uint8Array | undefined = undefined;
  let parsedBody: unknown = undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const maxBytes = requestLimit(url.pathname);
    const declaredLen = Number(request.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      const tooLargeHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applySecurityHeaders(tooLargeHeaders, isHttps);
      return new Response(
        JSON.stringify({ error: `Request payload exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` }),
        { status: 413, headers: tooLargeHeaders }
      );
    }
    if (isMultipartChunkRoute) {
      const ab = await request.arrayBuffer();
      if (ab.byteLength > maxBytes) {
        const tooLargeHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
        applySecurityHeaders(tooLargeHeaders, isHttps);
        return new Response(
          JSON.stringify({ error: `Request payload exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` }),
          { status: 413, headers: tooLargeHeaders }
        );
      }
      rawBytes = new Uint8Array(ab);
      parsedBody = rawBytes;
    } else {
      const baseMediaType = normalizeMediaType(request.headers.get('content-type') || '');
      if (
        isUnsafeHttpMethod(request.method) &&
        baseMediaType &&
        !isAllowedMutationContentType(matchedPath, baseMediaType)
      ) {
        const unsupHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
        applyCorsHeaders(unsupHeaders);
        applySecurityHeaders(unsupHeaders, isHttps);
        return new Response(
          JSON.stringify({
            code: 'UNSUPPORTED_MEDIA_TYPE',
            error: 'Unsupported Content-Type for this endpoint. Use application/json.'
          }),
          { status: 415, headers: unsupHeaders }
        );
      }
      rawBody = await request.text();
      if (rawBody.length > maxBytes) {
        const tooLargeHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
        applySecurityHeaders(tooLargeHeaders, isHttps);
        return new Response(
          JSON.stringify({ error: `Request payload exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` }),
          { status: 413, headers: tooLargeHeaders }
        );
      }
      if (rawBody.length > 0) {
        if (baseMediaType === 'application/x-www-form-urlencoded') {
          const formObj: Record<string, string> = {};
          new URLSearchParams(rawBody).forEach((v, k) => {
            formObj[k] = v;
          });
          parsedBody = formObj;
        } else if (isJsonMediaType(baseMediaType)) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            const badJsonHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
            applyCorsHeaders(badJsonHeaders);
            applySecurityHeaders(badJsonHeaders, isHttps);
            return new Response(JSON.stringify({ error: 'Invalid JSON request body.' }), {
              status: 400,
              headers: badJsonHeaders
            });
          }
        } else if (!baseMediaType) {
          // Empty content-type on public beacons and signed webhooks only
          if (isBeaconOrWebhookRoute) {
            try {
              parsedBody = JSON.parse(rawBody);
            } catch {
              parsedBody = rawBody;
            }
          } else {
            const unsupHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
            applyCorsHeaders(unsupHeaders);
            applySecurityHeaders(unsupHeaders, isHttps);
            return new Response(
              JSON.stringify({
                code: 'UNSUPPORTED_MEDIA_TYPE',
                error: 'Content-Type: application/json is required.'
              }),
              { status: 415, headers: unsupHeaders }
            );
          }
        } else {
          // Public beacons (/s/collect, /s/session, /s, /p) and signed webhooks may arrive as text/plain
          if (isBeaconOrWebhookRoute) {
            try {
              parsedBody = JSON.parse(rawBody);
            } catch {
              parsedBody = rawBody;
            }
          } else {
            parsedBody = rawBody;
          }
        }
      }
    }
  }

  let statusCode = 200;
  const responseHeaders = new Headers();
  const setCookies: string[] = [];

  applyCorsHeaders(responseHeaders);

  const reply: RouteReply = {
    code(s: number) {
      statusCode = s;
      return reply;
    },
    header(k: string, v: string) {
      responseHeaders.set(k, v);
      return reply;
    },
    setCookie(name: string, val: string, opts?: CookieOptions) {
      setCookies.push(serializeSetCookie(name, val, opts));
      return reply;
    },
    clearCookie(name: string, opts?: CookieOptions) {
      setCookies.push(serializeSetCookie(name, '', { ...opts, maxAge: 0 }));
      return reply;
    }
  };

  try {
    const routeReq = {
      method: request.method.toUpperCase(),
      url: url.pathname,
      body: parsedBody,
      rawBody,
      rawBytes,
      query: queryObj,
      params: hit.params,
      headers: headersObj,
      cookies: parseCookieHeader(headersObj.cookie),
      ip: headersObj['cf-connecting-ip'] || undefined,
      isTrustedProxy: true,
      countryCode: request.cf?.country || headersObj['cf-ipcountry'],
      origin: `${url.protocol}//${url.host}`,
      env
    };
    const csrfDenied = enforceGlobalCookieCsrf(routeReq, reply, matchedPath);
    if (csrfDenied) {
      const csrfHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applyCorsHeaders(csrfHeaders);
      applySecurityHeaders(csrfHeaders, isHttps);
      return new Response(JSON.stringify(csrfDenied), { status: 403, headers: csrfHeaders });
    }
    if (!validWorkspaceBody(matchedPath, parsedBody)) {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      applyCorsHeaders(headers);
      applySecurityHeaders(headers, isHttps);
      return new Response(JSON.stringify({ error: 'Invalid field type, value or collection size.' }), { status: 400, headers });
    }
    const result = await hit.handler(routeReq, reply);

    for (const c of setCookies) {
      responseHeaders.append('Set-Cookie', c);
    }
    applySecurityHeaders(responseHeaders, isHttps);

    if (isRedirectHttpPayload(result)) {
      responseHeaders.set('Location', result.__redirectUrl);
      return new Response(null, { status: 302, headers: responseHeaders });
    }

    if (isBinaryHttpPayload(result)) {
      if (!responseHeaders.has('Content-Type')) {
        responseHeaders.set('Content-Type', result.contentType);
      }
      if (!responseHeaders.has('Cache-Control')) {
        responseHeaders.set('Cache-Control', result.cacheControl);
      }
      return new Response((result.stream ?? result.bytes) as BodyInit, { status: statusCode, headers: responseHeaders });
    }

    if ((statusCode === 202 || statusCode === 204) && (result === '' || result === null || result === undefined)) {
      return new Response(null, { status: statusCode, headers: responseHeaders });
    }

    if (typeof result === 'string') {
      if (!responseHeaders.has('Content-Type')) {
        responseHeaders.set('Content-Type', 'text/plain; charset=utf-8');
      }
      return new Response(result, { status: statusCode, headers: responseHeaders });
    }

    if (!responseHeaders.has('Content-Type')) {
      responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
    }
    return new Response(JSON.stringify(result), { status: statusCode, headers: responseHeaders });
  } catch (err) {
    if (err instanceof WorkspaceConflictError) {
      const conflictHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applyCorsHeaders(conflictHeaders);
      applySecurityHeaders(conflictHeaders, isHttps);
      return new Response(JSON.stringify({ error: err.message }), {
        status: 409,
        headers: conflictHeaders
      });
    }
    if (err instanceof TransientServiceError) {
      const transientHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
      applyCorsHeaders(transientHeaders);
      applySecurityHeaders(transientHeaders, isHttps);
      return new Response(JSON.stringify({ code: err.code, error: err.message }), {
        status: 503,
        headers: transientHeaders
      });
    }
    console.error('[voution-edge] Unhandled route error:', url.pathname, err);
    const errHeaders = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
    applySecurityHeaders(errHeaders, isHttps);
    return new Response(
      JSON.stringify({
        error: 'Internal edge server error.'
      }),
      {
        status: 500,
        headers: errHeaders
      }
    );
  }
}

export async function handleEdgeScheduled(env?: EdgeEnv): Promise<void> {
  const repo = resolveEdgeRepository(env);
  if (!repo) {
    throw new Error('Cloudflare D1 database binding (DB) is required to run scheduled jobs.');
  }
  await runScheduledJobs(repo, env, { pruneExpired: true });
}
