import { hashStoredToken, isStoredTokenHash, randomToken, sha256Hex, timingSafeEqualStr } from './crypto.js';
import { OAUTH_ACCESS_PREFIX, verifyOAuthAccessToken } from '../services/mcpOAuth.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import {
  TransientServiceError,
  WorkspaceConflictError,
  type EdgeEnv,
  type PlatformRepository,
  type RouteReply,
  type RouteRequest,
  type UserAccountRow,
  type UserHydrationOptions,
  type UserProfile
} from '../types.js';

export const SESSION_COOKIE_NAME = '_bm_session';
const SESSION_TTL_SECONDS = 30 * 24 * 3600; // 30 days

export const DEFAULT_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https://media.voution.com https:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com",
  "child-src 'self' https://challenges.cloudflare.com",
  "connect-src 'self' https://media.voution.com https://challenges.cloudflare.com"
].join('; ');

export function readStringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function sanitizeDisplayName(
  raw: unknown,
  opts: { minLen?: number; maxLen?: number; label?: string } = {}
): { ok: true; value: string } | { ok: false; error: string } {
  const minLen = opts.minLen ?? 2;
  const maxLen = opts.maxLen ?? 80;
  const label = opts.label ?? 'Name';
  if (typeof raw !== 'string') {
    return { ok: false, error: `${label} must be a plain text string.` };
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { ok: false, error: `${label} cannot contain line breaks or control characters.` };
  }
  if (/[<>]/.test(raw)) {
    return { ok: false, error: `${label} cannot contain HTML angle brackets (< or >).` };
  }
  const trimmed = raw.trim();
  if (trimmed.length < minLen) {
    return {
      ok: false,
      error:
        minLen <= 1
          ? `${label} is required.`
          : `${label} must contain at least ${minLen} characters.`
    };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${label} must be ${maxLen} characters or fewer.` };
  }
  return { ok: true, value: trimmed };
}

export function presentSafeUserProfile(
  profile: UserProfile
): Omit<
  UserProfile,
  | 'passwordHash'
  | 'apiToken'
  | 'lastDeliveredVerificationToken'
  | 'lastDeliveredVerificationExpiresAt'
  | 'verificationTokenDeliveryPending'
  | 'verificationGeneration'
  | 'verificationAttempt'
  | 'verificationDeliveredAttempt'
> {
  const {
    passwordHash: _ignoredHash,
    apiToken: _ignoredToken,
    lastDeliveredVerificationToken: _ignoredLastVerifyToken,
    lastDeliveredVerificationExpiresAt: _ignoredLastVerifyExp,
    verificationTokenDeliveryPending: _ignoredVerifyPending,
    verificationGeneration: _generation,
    verificationAttempt: _attempt,
    verificationDeliveredAttempt: _deliveredAttempt,
    ...safeUser
  } = profile;
  return safeUser;
}

export function assertTrustedBrowserOrigin(req: RouteRequest, reply: RouteReply): boolean {
  const originHeader = req.headers?.origin?.trim();
  if (originHeader) {
    if (!isTrustedOrigin(originHeader, req.env)) {
      reply.code(403);
      return false;
    }
    return true;
  }
  const refererHeader = req.headers?.referer?.trim();
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      if (!isTrustedOrigin(refOrigin, req.env)) {
        reply.code(403);
        return false;
      }
      return true;
    } catch {
      reply.code(403);
      return false;
    }
  }
  // Fail closed when BOTH Origin and Referer are absent on cookie-authenticated browser mutations (SEC-14).
  reply.code(403);
  return false;
}

const UNSAFE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isUnsafeHttpMethod(method?: string): boolean {
  return Boolean(method && UNSAFE_HTTP_METHODS.has(method.toUpperCase()));
}

/**
 * Global CSRF defence for cookie-authenticated unsafe requests (SEC-14):
 * - Applies whenever a session cookie is present (and no Bearer/X-Mc-Auth token is authenticating instead).
 * - Exempts public unauthenticated endpoints (webhooks, OAuth token/revoke/DCR, public beacons) that
 *   never rely on session cookies.
 */
export function enforceGlobalCookieCsrf(
  req: RouteRequest,
  reply: RouteReply,
  pathname: string
): { error: string; code: string } | null {
  if (!isUnsafeHttpMethod(req.method)) return null;
  const hasSessionCookie = Boolean(getCookieValue(req, SESSION_COOKIE_NAME));
  if (!hasSessionCookie) return null;
  // Exempt endpoints that authenticate via provider signature, client credentials, or public keys
  if (
    pathname.startsWith('/api/v2/webhooks/') ||
    pathname.startsWith('/oauth/') ||
    pathname === '/s/collect' ||
    pathname === '/s/session' ||
    pathname === '/s' ||
    pathname === '/p'
  ) {
    return null;
  }
  if (!assertTrustedBrowserOrigin(req, reply)) {
    return {
      code: 'CSRF_ORIGIN_REQUIRED',
      error: 'Untrusted or missing Origin/Referer header for cookie-authenticated request.'
    };
  }
  return null;
}

/**
 * Normalize a Content-Type header down to its lowercase base media type (stripping parameters).
 */
export function normalizeMediaType(contentTypeHeader?: string): string {
  return (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
}

const JSON_STRUCTURED_SUFFIX_MEDIA_TYPE_SOURCE =
  "application\\/[a-z0-9.!#$%&'*+\\-^_`{|}~]+\\+json";

/**
 * Shared RFC 6838 JSON media-type matchers derived from one definition and used by the
 * mutation guard, Fastify, and Cloudflare Edge. Accepts `application/json` and
 * `application/<subtype>+json` (including underscores such as `_v1+json`).
 */
export const JSON_STRUCTURED_SUFFIX_MEDIA_TYPE_RE = new RegExp(
  `^${JSON_STRUCTURED_SUFFIX_MEDIA_TYPE_SOURCE}$`,
  'i'
);
export const JSON_STRUCTURED_SUFFIX_HEADER_RE = new RegExp(
  `^${JSON_STRUCTURED_SUFFIX_MEDIA_TYPE_SOURCE}(?:\\s*;.*)?$`,
  'i'
);

export function isJsonMediaType(contentTypeHeader?: string): boolean {
  const base = normalizeMediaType(contentTypeHeader);
  return base === 'application/json' || JSON_STRUCTURED_SUFFIX_MEDIA_TYPE_RE.test(base);
}

/**
 * Enforce JSON-only Content-Type for API mutations outside OAuth form routes, webhooks, beacons,
 * and binary/multipart upload routes (SEC-14), eliminating CORS-preflightless form/text CSRF vectors.
 */
export function isAllowedMutationContentType(pathname: string, contentTypeHeader?: string): boolean {
  const ct = normalizeMediaType(contentTypeHeader);
  if (!ct) return true; // Empty-body POST/DELETE/PATCH without Content-Type
  if (isJsonMediaType(ct)) return true;
  if (
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke' ||
    pathname.startsWith('/api/v2/webhooks/') ||
    pathname === '/s/collect' ||
    pathname === '/s/session' ||
    pathname === '/s' ||
    pathname === '/p'
  ) {
    return true;
  }
  if (
    pathname.startsWith('/api/v2/media/multipart/') ||
    pathname === '/api/v2/media/upload' ||
    pathname === '/api/v2/knowledge/upload-pdf'
  ) {
    return true;
  }
  return false;
}

function parseConfiguredOrigin(rawUrl?: string | null): string | null {
  const clean = rawUrl?.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

export function isProductionRuntime(env?: EdgeEnv): boolean {
  const nodeEnv = env?.NODE_ENV || (typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined);
  return String(nodeEnv || '').trim().toLowerCase() === 'production';
}

export function isLocalOriginAllowed(env?: EdgeEnv): boolean {
  const explicit = String(
    env?.ALLOW_LOCAL_ORIGINS ||
      (typeof process !== 'undefined' ? process.env?.ALLOW_LOCAL_ORIGINS : undefined) ||
      ''
  )
    .trim()
    .toLowerCase();
  if (explicit === '1' || explicit === 'true') return true;
  return !isProductionRuntime(env);
}

export function sanitizeTrackingIdentifier(raw: unknown, fallback: string, maxLen = 64): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '').slice(0, maxLen);
  return cleaned || fallback;
}

export function isTrustedOrigin(originHeader: string | null | undefined, env?: EdgeEnv): boolean {
  if (!originHeader) return false;
  const clean = originHeader.replace(/\/+$/, '').toLowerCase();
  const configured = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (configured && clean === configured) return true;
  if (
    clean === 'https://voution.com' ||
    clean === 'https://www.voution.com' ||
    clean === 'https://beeloftmetric.biz.id' ||
    clean === 'https://www.beeloftmetric.biz.id'
  ) {
    return true;
  }
  if (isLocalOriginAllowed(env) && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(clean)) {
    return true;
  }
  return false;
}

export function resolveTrustedHostOrigin(
  headers?: Record<string, string | undefined>,
  env?: EdgeEnv
): string {
  const configured = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (configured) return configured;

  const rawHost = headers?.host?.trim().toLowerCase() || '';
  if (rawHost) {
    const isLocal = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(rawHost);
    const isProdDomain =
      rawHost === 'voution.com' ||
      rawHost === 'www.voution.com' ||
      rawHost === 'beeloftmetric.biz.id' ||
      rawHost === 'www.beeloftmetric.biz.id';
    if (isLocal) {
      return `http://${rawHost}`;
    }
    if (isProdDomain) {
      return `https://${rawHost}`;
    }
  }

  return 'http://127.0.0.1:4000';
}

export function getRequestOrigin(req: RouteRequest): string {
  const configured = parseConfiguredOrigin(req.env?.PUBLIC_APP_URL);
  if (configured) return configured;
  if (req.origin && isTrustedOrigin(req.origin, req.env)) {
    return req.origin.replace(/\/+$/, '');
  }
  const resolved = resolveTrustedHostOrigin(req.headers, req.env);
  if (resolved) return resolved;
  return 'https://voution.com';
}

export function isHttpsRequest(req: RouteRequest): boolean {
  if (isProductionRuntime(req.env)) return true;
  const origin = getRequestOrigin(req);
  return origin.startsWith('https://');
}

function normalizeIpLiteral(raw: string | undefined | null): string {
  if (!raw) return '';
  let ip = raw.trim().toLowerCase();
  if (!ip) return '';
  // Strip port on bracketed IPv6 [addr]:port or IPv4 addr:port
  if (ip.startsWith('[')) {
    const end = ip.indexOf(']');
    if (end > 1) ip = ip.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v4)) ip = v4;
  }
  return ip;
}

function expandIpv6ToHextets(ip: string): string[] | null {
  if (!ip.includes(':')) return null;
  const clean = ip.split('%')[0];
  const parts = clean.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  // Reject IPv4-embedded suffix not already stripped above
  if ([...left, ...right].some((h) => !/^[0-9a-f]{1,4}$/i.test(h))) return null;
  if (parts.length === 1) {
    if (left.length !== 8) return null;
    return left.map((h) => h.padStart(4, '0'));
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [
    ...left.map((h) => h.padStart(4, '0')),
    ...Array.from({ length: missing }, () => '0000'),
    ...right.map((h) => h.padStart(4, '0'))
  ];
}

/**
 * Bucket IPv6 addresses by /64 so a single residential /64 allocation cannot rotate host bits
 * to evade IP rate limits (SEC-12). IPv4 addresses are returned canonicalized as-is.
 */
export function bucketRateLimitIp(rawIp: string): string {
  const ip = normalizeIpLiteral(rawIp);
  if (!ip) return 'unknown';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return ip;
  const hextets = expandIpv6ToHextets(ip);
  if (hextets) {
    return `${hextets.slice(0, 4).join(':')}::/64`;
  }
  return ip;
}

function canonicalizeIpLiteral(raw: string | undefined | null): string {
  const ip = normalizeIpLiteral(raw);
  if (!ip) return '';
  const hextets = expandIpv6ToHextets(ip);
  if (hextets) {
    return hextets.join(':');
  }
  return ip;
}

export function isTrustedProxyAddress(rawIp: string | undefined, env?: EdgeEnv): boolean {
  const ip = canonicalizeIpLiteral(rawIp);
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '0000:0000:0000:0000:0000:0000:0000:0001') return true;
  const extra = (env?.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((s) => canonicalizeIpLiteral(s))
    .filter(Boolean);
  return extra.includes(ip);
}

/**
 * Resolve exact trusted client IP address (without IPv6 /64 bucketing) for Turnstile `remoteip`
 * and session logs (SEC-12). Honors forwarded headers ONLY when `req.isTrustedProxy === true`.
 */
export function getClientAddress(req: RouteRequest): string {
  const peerIp = normalizeIpLiteral(req.ip);
  const trustedProxy = req.isTrustedProxy === true;

  if (trustedProxy) {
    const trustCfHeader =
      Boolean(req.env?.DB) ||
      String((req.env as Record<string, string | undefined> | undefined)?.TRUST_CF_CONNECTING_IP || '').toLowerCase() === 'true';
    if (trustCfHeader) {
      const cfIp = normalizeIpLiteral(req.headers?.['cf-connecting-ip']);
      if (cfIp) return cfIp;
    }

    const rawXff = req.headers?.['x-forwarded-for'];
    if (rawXff) {
      const hops = rawXff
        .split(',')
        .map((h) => normalizeIpLiteral(h))
        .filter(Boolean);
      for (let i = hops.length - 1; i >= 0; i -= 1) {
        if (!isTrustedProxyAddress(hops[i], req.env)) {
          return hops[i];
        }
      }
      if (hops.length > 0) {
        return hops[0];
      }
    }
  }

  return peerIp || 'unknown';
}

/**
 * Resolve rate-limit client IP key safely (SEC-12):
 * derives the IPv6 /64 bucket key from the trusted client address returned by `getClientAddress`.
 */
export function getClientIp(req: RouteRequest): string {
  return bucketRateLimitIp(getClientAddress(req));
}

export async function enforceRateLimit(params: {
  repo: PlatformRepository;
  reply: RouteReply;
  bucketKey: string;
  maxHits: number;
  windowSeconds: number;
  message?: string;
  /** Called on a rejected request with its position past the limit and Retry-After seconds. */
  onRejected?: (overBy: number, retryAfterSeconds: number) => Promise<void>;
}): Promise<{ error: string; retryAfterSeconds?: number } | null> {
  const res = await params.repo.checkRateLimit(
    params.bucketKey,
    params.maxHits,
    params.windowSeconds
  );
  params.reply.header('X-RateLimit-Remaining', String(res.remaining));
  params.reply.header('X-RateLimit-Reset', String(Math.ceil(res.resetAtMs / 1000)));
  if (!res.allowed) {
    const retrySec = Math.max(1, Math.ceil((res.resetAtMs - Date.now()) / 1000));
    params.reply.header('Retry-After', String(retrySec));
    params.reply.code(429);
    if (params.onRejected) await params.onRejected(res.count - params.maxHits, retrySec);
    return {
      error: params.message || `Too many requests. Please retry after ${retrySec} seconds.`,
      retryAfterSeconds: retrySec
    };
  }
  return null;
}

export function sanitizeExternalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'http:' || proto === 'mailto:' || proto === 'tel:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const REBINDING_DNS_SUFFIXES = [
  '.nip.io',
  '.sslip.io',
  '.xip.io',
  '.localtest.me',
  '.lvh.me',
  '.vcap.me',
  '.traefik.me'
];

const SELF_ORIGIN_HOSTS = ['voution.com', 'beeloftmetric.biz.id'];

export function isRebindingOrInternalHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  if (!host || !host.includes('.')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.includes(':')) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  if (REBINDING_DNS_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))) {
    return true;
  }
  return false;
}

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;

  // Standard dotted IPv4
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.').map((p) => Number(p));
    return isPrivateIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
  }

  // IPv6 checks (including IPv4-mapped ::ffff:a.b.c.d / ::ffff:xxxx:xxxx and NAT64 64:ff9b::)
  if (ip.includes(':')) {
    if (ip === '::' || ip === '::1') return true;
    const mappedDot = ip.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (mappedDot) {
      return isPrivateIpv4Octets(
        Number(mappedDot[1]),
        Number(mappedDot[2]),
        Number(mappedDot[3]),
        Number(mappedDot[4])
      );
    }
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
    }
    const nat64Dot = ip.match(/^64:ff9b::(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (nat64Dot) {
      return isPrivateIpv4Octets(
        Number(nat64Dot[1]),
        Number(nat64Dot[2]),
        Number(nat64Dot[3]),
        Number(nat64Dot[4])
      );
    }
    const firstHextet = ip.split(':')[0] || '0';
    const firstVal = parseInt(firstHextet, 16);
    if (!Number.isFinite(firstVal)) return true;
    // Accept global unicast only, excluding protocol assignments, documentation and 6to4.
    if ((firstVal & 0xe000) !== 0x2000 || firstVal === 0x2002) return true;
    const second = parseInt(ip.split(':')[1] || '0', 16);
    if (firstVal === 0x2001 && (second < 0x200 || second === 0xdb8)) return true;
    if (firstVal === 0x3fff && second < 0x1000) return true;
    return false;
  }

  return true;
}

export function sanitizePublicHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443' && parsed.port !== '8443') return null;

    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
    if (isRebindingOrInternalHost(host)) return null;
    if (SELF_ORIGIN_HOSTS.some((selfHost) => host === selfHost || host.endsWith(`.${selfHost}`))) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

let defaultDnsLookupOverride: DnsLookupFn | null = null;

export function setDefaultDnsLookupForTests(fn: DnsLookupFn | null): void {
  defaultDnsLookupOverride = fn;
}

export async function verifyPublicHttpsUrlDns(
  raw: string,
  lookupFn?: DnsLookupFn
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const safe = sanitizePublicHttpsUrl(raw);
  if (!safe) {
    return {
      ok: false,
      error:
        'webhookUrl must be a valid public https:// URL (localhost, private IPs, DNS rebinding domains, and self-origin URLs are blocked).'
    };
  }

  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  let resolver = lookupFn ?? defaultDnsLookupOverride ?? undefined;
  if (!resolver) {
    try {
      const dnsSpec = 'node:dns/promises';
      const dnsMod = (await import(/* @vite-ignore */ dnsSpec)) as {
        lookup: (
          hostname: string,
          opts: { all: true; verbatim: true }
        ) => Promise<Array<{ address: string }>>;
      };
      resolver = (h: string) => dnsMod.lookup(h, { all: true, verbatim: true });
    } catch {
      // Edge runtimes without node:dns fall back to syntactic checks already enforced above.
      return { ok: true, url: safe };
    }
  }

  try {
    const records = await resolver(host);
    if (!records || records.length === 0) {
      return {
        ok: false,
        error: 'webhookUrl hostname could not be resolved to a public IP address.'
      };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          error: 'webhookUrl resolves to a private, loopback, or reserved IP address and is blocked.'
        };
      }
    }
    return { ok: true, url: safe };
  } catch {
    return {
      ok: false,
      error: 'webhookUrl hostname failed DNS verification.'
    };
  }
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches and decodes a JSON response while keeping the abort timeout active through body reading.
 * Throws on network failure, timeout, truncated body read, or invalid JSON on an OK response.
 */
export async function fetchJsonWithTimeout<T = unknown>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<{ ok: boolean; status: number; data: T | null; rawText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const rawText = await res.text();
    if (!res.ok) {
      let errData: T | null = null;
      if (rawText) {
        try {
          errData = JSON.parse(rawText) as T;
        } catch {
          errData = null;
        }
      }
      return { ok: false, status: res.status, data: errData, rawText };
    }
    const parsed = JSON.parse(rawText) as T;
    return { ok: true, status: res.status, data: parsed, rawText };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveTurnstileAllowedHostnames(env?: EdgeEnv): Set<string> {
  const out = new Set<string>();
  const configured = env?.TURNSTILE_HOSTNAMES?.trim();
  if (configured) {
    for (const part of configured.split(',')) {
      const h = part.trim().toLowerCase();
      if (h) out.add(h);
    }
    return out;
  }
  const appUrl = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (appUrl) {
    try {
      const host = new URL(appUrl).hostname.toLowerCase();
      if (host && host !== 'localhost' && host !== '127.0.0.1') {
        out.add(host);
        if (!host.startsWith('www.')) out.add(`www.${host}`);
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (out.size === 0) {
    out.add('voution.com');
    out.add('www.voution.com');
  }
  return out;
}

export function getTurnstileConfig(env?: EdgeEnv) {
  const siteKey = env?.TURNSTILE_SITE_KEY?.trim() || null;
  const secretKey = env?.TURNSTILE_SECRET_KEY?.trim() || null;
  return { siteKey, secretKey, misconfigured: Boolean(siteKey) !== Boolean(secretKey) };
}

export async function verifyTurnstileToken(params: {
  env?: EdgeEnv;
  token: unknown;
  expectedAction: string;
  clientIp?: string;
}): Promise<{ ok: true; skipped?: boolean } | { ok: false; status: number; error: string }> {
  const { secretKey, misconfigured } = getTurnstileConfig(params.env);
  if (misconfigured) {
    return { ok: false, status: 503, error: 'Human verification is temporarily unavailable.' };
  }
  if (!secretKey) {
    return { ok: true, skipped: true };
  }

  const token = typeof params.token === 'string' ? params.token.trim() : '';
  const allowedHostnames = resolveTurnstileAllowedHostnames(params.env);
  if (!token || token.length > 2048 || allowedHostnames.size === 0) {
    return {
      ok: false,
      status: 403,
      error: 'Please complete the human verification challenge before continuing.'
    };
  }

  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };
  try {
    const form = new URLSearchParams({
      secret: secretKey,
      response: token
    });
    const ip = params.clientIp?.trim();
    if (ip && ip !== 'unknown') {
      form.set('remoteip', ip);
    }
    const res = await fetchWithTimeout(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      },
      10_000
    );
    if (!res.ok) {
      return {
        ok: false,
        status: 403,
        error: 'Human verification failed. Please refresh the challenge and try again.'
      };
    }
    result = (await res.json()) as typeof result;
  } catch {
    return {
      ok: false,
      status: 403,
      error: 'Human verification failed. Please refresh the challenge and try again.'
    };
  }

  const returnedHost = typeof result.hostname === 'string' ? result.hostname.trim().toLowerCase() : '';
  const returnedAction = typeof result.action === 'string' ? result.action.trim() : '';

  if (
    result.success !== true ||
    returnedAction !== params.expectedAction ||
    !allowedHostnames.has(returnedHost)
  ) {
    return {
      ok: false,
      status: 403,
      error: 'Human verification failed or expired. Please try again.'
    };
  }

  return { ok: true };
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function getCookieValue(req: RouteRequest, name: string): string | undefined {
  if (req.cookies && req.cookies[name]) return req.cookies[name];
  const parsed = parseCookieHeader(req.headers?.cookie);
  return parsed[name];
}

export async function issueUserSession(params: {
  repo: PlatformRepository;
  req: RouteRequest;
  reply: RouteReply;
  userId: number;
}): Promise<string> {
  const rawToken = randomToken('bms', 28);
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await params.repo.createSession({
    tokenHash,
    userId: params.userId,
    expiresAt,
    ip: getClientAddress(params.req) || null,
    userAgent: params.req.headers?.['user-agent'] || null,
    createdAt: now.toISOString()
  });

  params.reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(params.req),
    maxAge: SESSION_TTL_SECONDS
  });

  return rawToken;
}

export async function destroyUserSession(params: {
  repo: PlatformRepository;
  req: RouteRequest;
  reply: RouteReply;
}): Promise<void> {
  const rawToken = getCookieValue(params.req, SESSION_COOKIE_NAME);
  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    await params.repo.deleteSession(tokenHash);
  }
  params.reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(params.req)
  });
}

async function enforceUserEntitlements(
  repo: PlatformRepository,
  user: UserAccountRow
): Promise<UserAccountRow> {
  if (!evaluateUserTrialStatus(user)) {
    return user;
  }
  try {
    await repo.saveUser(user);
    return user;
  } catch (err) {
    if (!(err instanceof WorkspaceConflictError)) throw err;
    const updated = await runAtomicUserMutation(repo, user.userId, (fresh) => ({
      save: evaluateUserTrialStatus(fresh),
      value: true
    }));
    return updated?.user ?? user;
  }
}

export type AuthMethod = 'session' | 'api_token';

export interface AuthContext {
  user: UserAccountRow;
  authMethod: AuthMethod;
  /** Narrowed MCP scopes granted to an OAuth 2.1 access token (intersected with account scopes). */
  grantedMcpScopes?: string[];
  /** Optional brand blogId restriction selected by the human user on the OAuth 2.1 consent screen. */
  allowedBrandIds?: number[] | null;
  oauthClientName?: string;
  oauthGrantId?: string;
}

export interface AuthResolveOptions extends UserHydrationOptions {
  /**
   * Must be explicitly true ONLY on `/mcp` so OAuth 2.1 `bmo_at_*` access tokens (which carry
   * narrow MCP scopes and brand restrictions) are never accepted as full-account REST keys (SEC-03).
   */
  allowMcpOAuthToken?: boolean;
}

const API_TOKEN_LAST_USED_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

export async function resolveAuthContext(
  req: RouteRequest,
  repo: PlatformRepository,
  options?: AuthResolveOptions
): Promise<AuthContext | null> {
  // Authentication alone never needs large collections. Select only the
  // collections consumed by each route family before loading a workspace.
  if (!options?.chunks) {
    const path = (req.url || '').split('?')[0];
    const chunks: UserHydrationOptions['chunks'] =
      path.startsWith('/mcp') || path.includes('/delete-profile') ? 'all' :
      path.includes('/inbox/threads') ? ['inboxThreads', 'threadMessages'] :
      /\/(planner|tasks|evolution|reports|hashtags|reporting|autolists|restore-brand)(\/|$)/.test(path)
        ? ['plannerPosts', 'deletedPosts'] : 'none';
    options = { ...options, chunks };
  }
  // 1. Check session cookie
  const rawCookie = getCookieValue(req, SESSION_COOKIE_NAME);
  if (rawCookie) {
    const tokenHash = await sha256Hex(rawCookie);
    const session = await repo.getSession(tokenHash);
    if (session) {
      const user = await repo.getUserById(session.userId, options);
      if (user && user.status === 'ACTIVE') {
        return { user: await enforceUserEntitlements(repo, user), authMethod: 'session' };
      }
    }
  }

  // 2. Check OAuth 2.1 MCP access token (bmo_at_*) - ONLY allowed on /mcp (SEC-03) and strictly authMethod: 'api_token'
  const mcAuth = req.headers?.['x-mc-auth']?.trim();
  const authHeader = req.headers?.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  if (
    (bearer && bearer.startsWith(OAUTH_ACCESS_PREFIX)) ||
    (mcAuth && mcAuth.startsWith(OAUTH_ACCESS_PREFIX))
  ) {
    if (!options?.allowMcpOAuthToken || !bearer || !bearer.startsWith(OAUTH_ACCESS_PREFIX)) {
      return null;
    }
    const oauthHit = await verifyOAuthAccessToken(repo, bearer, {
      ...options,
      expectedOrigin: getRequestOrigin(req)
    });
    if (oauthHit && oauthHit.user.emailVerified) {
      return {
        user: await enforceUserEntitlements(repo, oauthHit.user),
        authMethod: 'api_token',
        grantedMcpScopes: [...oauthHit.grant.scopes],
        allowedBrandIds: oauthHit.grant.allowedBrandIds ? [...oauthHit.grant.allowedBrandIds] : null,
        oauthClientName: oauthHit.grant.clientName,
        oauthGrantId: oauthHit.grant.id
      };
    }
    return null;
  }

  // 3. Check X-Mc-Auth or static Bearer API token (bm_live_*)
  const apiToken = mcAuth || bearer;
  if (apiToken) {
    const user = await repo.getUserByApiToken(apiToken, options);
    if (user && user.status === 'ACTIVE' && user.emailVerified) {
      const isTokenExpiredAt = (u: UserAccountRow, atMs: number): boolean => {
        const exp = u.workspace.user.apiTokenExpiresAt;
        return Boolean(exp && Number.isFinite(Date.parse(exp)) && atMs >= Date.parse(exp));
      };
      if (isTokenExpiredAt(user, Date.now())) {
        return null;
      }
      let resolvedUser = user;
      const prevUsed = user.workspace.user.apiTokenLastUsedAt;
      const prevMs = prevUsed ? Date.parse(prevUsed) : NaN;
      const nowMs = Date.now();
      if (!Number.isFinite(prevMs) || nowMs - prevMs >= API_TOKEN_LAST_USED_TOUCH_INTERVAL_MS) {
        const nowIso = new Date(nowMs).toISOString();
        const hashedApiToken = await hashStoredToken(apiToken);
        const matchesPersistedToken = (stored: string | null | undefined): boolean => {
          const cleanStored = (stored || '').trim();
          if (!cleanStored) return false;
          if (isStoredTokenHash(cleanStored)) {
            return timingSafeEqualStr(cleanStored, hashedApiToken);
          }
          return timingSafeEqualStr(cleanStored, apiToken);
        };
        let touched: { user: UserAccountRow; value: 'INVALID' | 'SKIP' | 'UPDATED' } | null;
        try {
          touched = await runAtomicUserMutation(
            repo,
            user.userId,
            (fresh) => {
              if (
                fresh.status !== 'ACTIVE' ||
                !fresh.emailVerified ||
                !matchesPersistedToken(fresh.apiToken) ||
                isTokenExpiredAt(fresh, Date.now())
              ) {
                return { save: false, value: 'INVALID' as const };
              }
              const freshPrev = fresh.workspace.user.apiTokenLastUsedAt;
              const freshPrevMs = freshPrev ? Date.parse(freshPrev) : NaN;
              if (
                Number.isFinite(freshPrevMs) &&
                (nowMs <= freshPrevMs || nowMs - freshPrevMs < API_TOKEN_LAST_USED_TOUCH_INTERVAL_MS)
              ) {
                return { save: false, value: 'SKIP' as const };
              }
              fresh.workspace.user.apiTokenLastUsedAt = nowIso;
              return { save: true, value: 'UPDATED' as const };
            },
            { hydration: { chunks: 'none' } }
          );
        } catch {
          throw new TransientServiceError('Unable to validate API token state. Please retry.');
        }
        if (!touched || touched.value === 'INVALID') {
          return null;
        }
        // Reload on BOTH UPDATED and SKIP so concurrent requests that lost the last-use touch race
        // receive the bumped account version instead of failing subsequent writes with 409.
        // Never fall back to the pre-update snapshot if reload fails after the version moved.
        if (touched?.value === 'UPDATED' || touched?.value === 'SKIP') {
          let reloaded: UserAccountRow | null | undefined;
          let reloadFailed = false;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              reloaded = await repo.getUserById(user.userId, options);
              reloadFailed = false;
              break;
            } catch {
              reloadFailed = true;
            }
          }
          if (reloadFailed) {
            throw new TransientServiceError(
              'Unable to reload current account state after token validation. Please retry.'
            );
          }
          if (
            !reloaded ||
            reloaded.status !== 'ACTIVE' ||
            !reloaded.emailVerified ||
            !matchesPersistedToken(reloaded.apiToken) ||
            isTokenExpiredAt(reloaded, Date.now())
          ) {
            return null;
          }
          resolvedUser = reloaded;
        }
      }
      if (isTokenExpiredAt(resolvedUser, Date.now())) {
        return null;
      }
      return { user: await enforceUserEntitlements(repo, resolvedUser), authMethod: 'api_token' };
    }
  }

  return null;
}

export async function resolveAuthenticatedUser(
  req: RouteRequest,
  repo: PlatformRepository,
  options?: AuthResolveOptions
): Promise<UserAccountRow | null> {
  const ctx = await resolveAuthContext(req, repo, options);
  return ctx ? ctx.user : null;
}

export async function requireAuthContext(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository,
  options?: AuthResolveOptions
): Promise<AuthContext | null> {
  const ctx = await resolveAuthContext(req, repo, options);
  if (!ctx) {
    reply.code(401);
    return null;
  }
  return ctx;
}

export async function requireUser(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository,
  options?: AuthResolveOptions
): Promise<UserAccountRow | null> {
  const ctx = await requireAuthContext(req, reply, repo, options);
  return ctx ? ctx.user : null;
}

/**
 * Backoffice admin guard (SEC-03): strictly browser-session only (no static API tokens or MCP OAuth
 * tokens), requires ADMIN role, and enforces trusted browser Origin on unsafe HTTP methods.
 */
export async function requireAdminSession(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository,
  options?: UserHydrationOptions
): Promise<
  | { ok: true; user: UserAccountRow }
  | { ok: false; response: { error: string; code?: string } }
> {
  const auth = await requireAuthContext(req, reply, repo, options);
  if (!auth) {
    return { ok: false, response: { error: 'Authentication required.' } };
  }
  if (auth.authMethod !== 'session') {
    reply.code(403);
    return {
      ok: false,
      response: {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Backoffice administration requires a signed-in human browser session (API and OAuth tokens are rejected).'
      }
    };
  }
  if (auth.user.role !== 'ADMIN') {
    reply.code(403);
    return { ok: false, response: { error: 'Administrator privileges required.' } };
  }
  if (isUnsafeHttpMethod(req.method) && !assertTrustedBrowserOrigin(req, reply)) {
    return {
      ok: false,
      response: {
        code: 'CSRF_ORIGIN_REQUIRED',
        error: 'Untrusted or missing request origin for Backoffice mutation.'
      }
    };
  }
  return { ok: true, user: auth.user };
}
