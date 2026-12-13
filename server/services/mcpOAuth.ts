import {
  hmacSha256Hex,
  randomToken,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStr
} from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { MCP_SCOPE_CATALOG, type McpScopeId } from './mcpScopes.js';
import type {
  EdgeEnv,
  McpOAuthGrant,
  PlatformRepository,
  UserAccountRow,
  UserHydrationOptions
} from '../types.js';

export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600; // 30 days
export const OAUTH_AUTH_CODE_TTL_SECONDS = 300; // 5 minutes
export const MAX_OAUTH_GRANTS_PER_USER = 25;

export const OAUTH_ACCESS_PREFIX = 'bmo_at_';
export const OAUTH_REFRESH_PREFIX = 'bmo_rt_';
const CLIENT_ID_PREFIX = 'vmc_';
const AUTH_CODE_PREFIX = 'bmo_ac_';
const CLIENT_HMAC_DOMAIN = 'voution-mcp-oauth-client-v1:';
const CODE_HMAC_DOMAIN = 'voution-mcp-oauth-code-v1:';

const VALID_SCOPE_IDS = new Set<string>(MCP_SCOPE_CATALOG.map((s) => s.id));
const DEFAULT_OAUTH_SCOPES: McpScopeId[] = MCP_SCOPE_CATALOG
  .filter((s) => s.defaultEnabled)
  .map((s) => s.id);

const ALLOWED_DESKTOP_SCHEMES = new Set([
  'cursor:',
  'claude:',
  'vscode:',
  'vscode-insiders:',
  'windsurf:',
  'antigravity:'
]);

const PKCE_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;

let ephemeralOAuthSecret: string | null = null;

function resolveOAuthSigningSecret(env?: EdgeEnv): string | null {
  const configured = env?.APP_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (env?.DB && env.ALLOW_EPHEMERAL_MEMORY_FALLBACK !== 'true') {
    return null;
  }
  if (!ephemeralOAuthSecret) {
    ephemeralOAuthSecret = randomToken('vmoauth_dev', 24);
  }
  return ephemeralOAuthSecret;
}

function resolveOAuthVerificationSecrets(env?: EdgeEnv): string[] {
  const secrets: string[] = [];
  const primary = resolveOAuthSigningSecret(env);
  if (primary) secrets.push(primary);
  const previousRaw = env?.APP_ENCRYPTION_KEY_PREVIOUS || '';
  for (const part of previousRaw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length >= 16 && !secrets.includes(trimmed)) {
      secrets.push(trimmed);
    }
  }
  return secrets;
}

function toBase64Url(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < utf8.length; i += 1) {
    bin += String.fromCharCode(utf8[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64u: string): string | null {
  if (!b64u || !/^[A-Za-z0-9_-]+$/.test(b64u)) return null;
  try {
    const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function isAllowedOAuthRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || trimmed !== raw) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  // OAuth 2.1 forbids fragments, embedded credentials, and wildcards in redirect URIs
  if (parsed.hash || parsed.username || parsed.password || trimmed.includes('*')) {
    return false;
  }
  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (ALLOWED_DESKTOP_SCHEMES.has(proto)) {
    return Boolean(host || parsed.pathname);
  }
  if (proto === 'http:') {
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  }
  if (proto === 'https:') {
    if (!host || !host.includes('.')) return false;
    // Block raw IPv4/IPv6 literals, DNS rebinding wildcard domains, and private/internal DNS suffixes
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.home.arpa') ||
      host === 'metadata.google.internal' ||
      host === 'nip.io' ||
      host.endsWith('.nip.io') ||
      host === 'sslip.io' ||
      host.endsWith('.sslip.io') ||
      host === 'xip.io' ||
      host.endsWith('.xip.io') ||
      host === 'localtest.me' ||
      host.endsWith('.localtest.me') ||
      host === 'lvh.me' ||
      host.endsWith('.lvh.me') ||
      host === 'vcap.me' ||
      host.endsWith('.vcap.me')
    ) {
      return false;
    }
    return true;
  }
  return false;
}

export type TokenEndpointAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface RegisteredMcpOAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  clientSecretHashPrefix?: string;
  issuedAt: number;
}

interface CompactClientClaims {
  n: string;
  r: string[];
  m: TokenEndpointAuthMethod;
  s?: string;
  iat: number;
}

/**
 * RFC 9728 Protected Resource Metadata served at /.well-known/oauth-protected-resource
 * and /.well-known/oauth-protected-resource/mcp.
 */
export function buildProtectedResourceMetadata(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, '');
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: MCP_SCOPE_CATALOG.map((s) => s.id),
    bearer_methods_supported: ['header'],
    resource_name: 'Voution Remote MCP Server',
    resource_documentation: `${base}/docs`
  };
}

/**
 * RFC 8414 Authorization Server Metadata served at /.well-known/oauth-authorization-server
 * (and /.well-known/openid-configuration for older discovery clients).
 */
export function buildAuthorizationServerMetadata(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, '');
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: MCP_SCOPE_CATALOG.map((s) => s.id),
    service_documentation: `${base}/docs`
  };
}

/**
 * RFC 7591 Dynamic Client Registration using self-authenticating HMAC-signed client_id
 * (zero D1 table bloat under public registration requests).
 */
export async function registerDynamicOAuthClient(
  env: EdgeEnv | undefined,
  body: Record<string, unknown>
): Promise<
  | {
      ok: true;
      response: Record<string, unknown>;
    }
  | { ok: false; status: number; error: string; errorDescription: string }
> {
  const secret = resolveOAuthSigningSecret(env);
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: 'server_error',
      errorDescription: 'APP_ENCRYPTION_KEY must be configured for OAuth 2.1 client registration.'
    };
  }

  const rawName = typeof body.client_name === 'string' ? body.client_name.trim() : 'MCP Client';
  const clientName = (rawName || 'MCP Client').replace(/[\r\n\t]+/g, ' ').slice(0, 80);

  if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_redirect_uri',
      errorDescription: 'redirect_uris must be a non-empty array of valid HTTPS, loopback, or approved desktop URIs.'
    };
  }
  if (body.redirect_uris.length > 5) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_redirect_uri',
      errorDescription: 'At most 5 redirect_uris may be registered per dynamic client.'
    };
  }

  const redirectUris: string[] = [];
  const seen = new Set<string>();
  for (const candidate of body.redirect_uris) {
    if (!isAllowedOAuthRedirectUri(candidate)) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_redirect_uri',
        errorDescription:
          'Rejected redirect_uri. Use public HTTPS URLs (no IP literals or fragments), loopback http://localhost / http://127.0.0.1, or approved desktop MCP schemes.'
      };
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      redirectUris.push(candidate);
    }
  }

  const rawAuthMethod = body.token_endpoint_auth_method;
  let tokenEndpointAuthMethod: TokenEndpointAuthMethod = 'none';
  if (
    rawAuthMethod === 'none' ||
    rawAuthMethod === 'client_secret_post' ||
    rawAuthMethod === 'client_secret_basic'
  ) {
    tokenEndpointAuthMethod = rawAuthMethod;
  } else if (rawAuthMethod !== undefined) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      errorDescription:
        'Unsupported token_endpoint_auth_method. Supported: none, client_secret_post, client_secret_basic.'
    };
  }

  if (Array.isArray(body.grant_types)) {
    const allowedGrants = new Set(['authorization_code', 'refresh_token']);
    for (const g of body.grant_types) {
      if (!allowedGrants.has(String(g))) {
        return {
          ok: false,
          status: 400,
          error: 'invalid_client_metadata',
          errorDescription: `Unsupported grant_type "${String(g)}". Supported: authorization_code, refresh_token.`
        };
      }
    }
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const claims: CompactClientClaims = {
    n: clientName,
    r: redirectUris,
    m: tokenEndpointAuthMethod,
    iat: issuedAt
  };

  let rawClientSecret: string | undefined;
  if (tokenEndpointAuthMethod !== 'none') {
    rawClientSecret = randomToken('bmo_cs', 24);
    claims.s = (await sha256Hex(rawClientSecret)).slice(0, 32);
  }

  const payloadB64 = toBase64Url(JSON.stringify(claims));
  const sig = (await hmacSha256Hex(secret, `${CLIENT_HMAC_DOMAIN}${payloadB64}`)).slice(0, 32);
  const clientId = `${CLIENT_ID_PREFIX}${payloadB64}.${sig}`;
  if (clientId.length > 2048) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      errorDescription: 'Registered redirect_uris exceed maximum encoded client metadata length.'
    };
  }

  const response: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: issuedAt,
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: tokenEndpointAuthMethod,
    scope: DEFAULT_OAUTH_SCOPES.join(' ')
  };
  if (rawClientSecret) {
    response.client_secret = rawClientSecret;
    response.client_secret_expires_at = 0;
  }
  return { ok: true, response };
}

function parseVerifiedClientClaimsFromClientId(
  clientId: string
): RegisteredMcpOAuthClient | null {
  if (!clientId || !clientId.startsWith(CLIENT_ID_PREFIX) || clientId.length > 2048) return null;
  const rest = clientId.slice(CLIENT_ID_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot >= rest.length - 1) return null;
  const decoded = fromBase64Url(rest.slice(0, dot));
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as CompactClientClaims;
    if (
      !parsed ||
      typeof parsed.n !== 'string' ||
      !Array.isArray(parsed.r) ||
      parsed.r.length === 0 ||
      !parsed.r.every((u) => isAllowedOAuthRedirectUri(u))
    ) {
      return null;
    }
    const m: TokenEndpointAuthMethod =
      parsed.m === 'client_secret_post' || parsed.m === 'client_secret_basic' ? parsed.m : 'none';
    return {
      clientId,
      clientName: parsed.n,
      redirectUris: parsed.r,
      tokenEndpointAuthMethod: m,
      clientSecretHashPrefix: typeof parsed.s === 'string' ? parsed.s : undefined,
      issuedAt: Number(parsed.iat) || 0
    };
  } catch {
    return null;
  }
}

export async function verifyRegisteredOAuthClient(
  env: EdgeEnv | undefined,
  clientId: string | undefined
): Promise<RegisteredMcpOAuthClient | null> {
  if (!clientId || typeof clientId !== 'string') return null;
  if (!clientId.startsWith(CLIENT_ID_PREFIX) || clientId.length > 2048) return null;
  const secrets = resolveOAuthVerificationSecrets(env);
  if (secrets.length === 0) return null;

  const rest = clientId.slice(CLIENT_ID_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot >= rest.length - 1) return null;
  const payloadB64 = rest.slice(0, dot);
  const providedSig = rest.slice(dot + 1);
  let matchedSecret = false;
  for (const secret of secrets) {
    const expectedSig = (await hmacSha256Hex(secret, `${CLIENT_HMAC_DOMAIN}${payloadB64}`)).slice(0, 32);
    if (timingSafeEqualStr(providedSig, expectedSig)) {
      matchedSecret = true;
      break;
    }
  }
  if (!matchedSecret) return null;

  return parseVerifiedClientClaimsFromClientId(clientId);
}

export function parseRequestedOAuthScopes(rawScope: unknown): {
  valid: McpScopeId[];
  ignored: string[];
} {
  if (typeof rawScope !== 'string' || !rawScope.trim()) {
    return { valid: [...DEFAULT_OAUTH_SCOPES], ignored: [] };
  }
  const parts = rawScope.trim().split(/[\s,]+/).filter(Boolean);
  const valid: McpScopeId[] = [];
  const ignored: string[] = [];
  const seen = new Set<string>();
  for (const tok of parts) {
    // Allow standard harmless generic tokens ('mcp', 'openid', 'offline_access') without failing DCR clients
    if (VALID_SCOPE_IDS.has(tok)) {
      if (!seen.has(tok)) {
        seen.add(tok);
        valid.push(tok as McpScopeId);
      }
    } else if (tok !== 'openid' && tok !== 'offline_access' && tok !== 'mcp') {
      ignored.push(tok.slice(0, 64));
    }
  }
  if (valid.length === 0) {
    return { valid: [...DEFAULT_OAUTH_SCOPES], ignored };
  }
  return { valid, ignored };
}

export function normalizeMcpResource(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.search || parsed.hash) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '';
    return `${parsed.origin.toLowerCase()}${cleanPath}`;
  } catch {
    return null;
  }
}

export async function validateAuthorizeRequestParams(
  env: EdgeEnv | undefined,
  params: Record<string, unknown>,
  expectedOrigin?: string
): Promise<
  | {
      ok: true;
      client: RegisteredMcpOAuthClient;
      redirectUri: string;
      codeChallenge: string;
      state: string | null;
      resource: string | null;
      requestedScopes: McpScopeId[];
      ignoredScopes: string[];
    }
  | {
      ok: false;
      status: number;
      error: string;
      errorDescription: string;
      safeRedirectUri?: string;
      state?: string | null;
    }
> {
  const clientIdParam = typeof params.client_id === 'string' ? params.client_id : undefined;
  const client = await verifyRegisteredOAuthClient(env, clientIdParam);
  if (!client) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_client',
      errorDescription: 'Unknown or invalid client_id. Register first via POST /oauth/register.'
    };
  }

  const redirectUriParam = typeof params.redirect_uri === 'string' ? params.redirect_uri : '';
  const redirectUri = redirectUriParam || (client.redirectUris.length === 1 ? client.redirectUris[0] : '');
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_redirect_uri',
      errorDescription: 'redirect_uri does not exactly match any registered URI for this client.'
    };
  }

  const state = typeof params.state === 'string' && params.state.length > 0 ? params.state.slice(0, 512) : null;

  if (params.response_type !== 'code') {
    return {
      ok: false,
      status: 400,
      error: 'unsupported_response_type',
      errorDescription: 'Only response_type=code is supported by OAuth 2.1.',
      safeRedirectUri: redirectUri,
      state
    };
  }

  const method = typeof params.code_challenge_method === 'string' ? params.code_challenge_method : '';
  if (method !== 'S256') {
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      errorDescription: 'PKCE with code_challenge_method=S256 is mandatory (plain is forbidden in OAuth 2.1).',
      safeRedirectUri: redirectUri,
      state
    };
  }

  const codeChallenge = typeof params.code_challenge === 'string' ? params.code_challenge : '';
  if (!PKCE_CHALLENGE_RE.test(codeChallenge)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      errorDescription: 'Valid base64url PKCE code_challenge (43-128 characters) is required.',
      safeRedirectUri: redirectUri,
      state
    };
  }

  if (params.scope !== undefined && typeof params.scope !== 'string') {
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      errorDescription: 'scope must be a space-delimited string.',
      safeRedirectUri: redirectUri,
      state
    };
  }

  const expectedResource = expectedOrigin ? normalizeMcpResource(`${expectedOrigin.replace(/\/+$/, '')}/mcp`) : null;
  const rawResource =
    typeof params.resource === 'string' && params.resource.trim()
      ? params.resource.trim().slice(0, 300)
      : null;
  let resource: string | null = expectedResource;
  if (rawResource !== null) {
    const normalized = normalizeMcpResource(rawResource);
    if (!normalized || (expectedResource && normalized !== expectedResource)) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_target',
        errorDescription: 'resource must match this server MCP endpoint (<origin>/mcp).',
        safeRedirectUri: redirectUri,
        state
      };
    }
    resource = normalized;
  }

  const { valid, ignored } = parseRequestedOAuthScopes(params.scope);
  return {
    ok: true,
    client,
    redirectUri,
    codeChallenge,
    state,
    resource,
    requestedScopes: valid,
    ignoredScopes: ignored
  };
}

interface AuthCodeClaims {
  jti: string;
  uid: number;
  cid: string;
  cname: string;
  ruri: string;
  sc: McpScopeId[];
  br: number[] | null;
  cc: string;
  res: string | null;
  exp: number;
}

export async function issueAuthorizationCode(
  env: EdgeEnv | undefined,
  params: {
    userId: number;
    client: RegisteredMcpOAuthClient;
    redirectUri: string;
    scopes: McpScopeId[];
    allowedBrandIds: number[] | null;
    codeChallenge: string;
    resource: string | null;
  }
): Promise<string | null> {
  const secret = resolveOAuthSigningSecret(env);
  if (!secret) return null;
  const claims: AuthCodeClaims = {
    jti: randomToken('ac', 12),
    uid: params.userId,
    cid: params.client.clientId,
    cname: params.client.clientName,
    ruri: params.redirectUri,
    sc: params.scopes,
    br: params.allowedBrandIds && params.allowedBrandIds.length > 0 ? params.allowedBrandIds : null,
    cc: params.codeChallenge,
    res: params.resource,
    exp: Date.now() + OAUTH_AUTH_CODE_TTL_SECONDS * 1000
  };
  const b64 = toBase64Url(JSON.stringify(claims));
  const sig = await hmacSha256Hex(secret, `${CODE_HMAC_DOMAIN}${b64}`);
  return `${AUTH_CODE_PREFIX}${b64}.${sig}`;
}

async function verifyAuthorizationCode(
  env: EdgeEnv | undefined,
  code: string | undefined
): Promise<AuthCodeClaims | null> {
  if (!code || typeof code !== 'string' || !code.startsWith(AUTH_CODE_PREFIX)) return null;
  const secret = resolveOAuthSigningSecret(env);
  if (!secret) return null;
  const rest = code.slice(AUTH_CODE_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot >= rest.length - 1) return null;
  const b64 = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expected = await hmacSha256Hex(secret, `${CODE_HMAC_DOMAIN}${b64}`);
  if (!timingSafeEqualStr(sig, expected)) return null;
  const decoded = fromBase64Url(b64);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as AuthCodeClaims;
    if (
      !parsed ||
      typeof parsed.jti !== 'string' ||
      !Number.isInteger(parsed.uid) ||
      parsed.uid <= 0 ||
      typeof parsed.cid !== 'string' ||
      typeof parsed.ruri !== 'string' ||
      typeof parsed.cc !== 'string' ||
      !Array.isArray(parsed.sc) ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractClientCredentials(
  headers: Record<string, string | undefined> | undefined,
  body: Record<string, string | undefined>
): { clientId?: string; clientSecret?: string } {
  const auth = headers?.authorization;
  if (auth && auth.startsWith('Basic ')) {
    try {
      const decoded = atob(auth.slice(6).trim());
      const colon = decoded.indexOf(':');
      if (colon > 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, colon)),
          clientSecret: decodeURIComponent(decoded.slice(colon + 1))
        };
      }
    } catch {
      // Ignore malformed Basic header; fall back to body params
    }
  }
  return {
    clientId: body.client_id,
    clientSecret: body.client_secret
  };
}

async function verifyConfidentialSecretIfRequired(
  client: RegisteredMcpOAuthClient,
  providedSecret: string | undefined
): Promise<boolean> {
  if (client.tokenEndpointAuthMethod === 'none') return true;
  if (!client.clientSecretHashPrefix || !providedSecret) return false;
  const actual = (await sha256Hex(providedSecret)).slice(0, 32);
  return timingSafeEqualStr(actual, client.clientSecretHashPrefix);
}

function parseStructuredOAuthToken(
  token: string,
  prefix: string
): { userId: number; grantId: string } | null {
  if (!token.startsWith(prefix)) return null;
  const rest = token.slice(prefix.length);
  const parts = rest.split('.');
  if (parts.length !== 3) return null;
  const userId = Number(parts[0]);
  const grantId = parts[1];
  const secretPart = parts[2];
  if (
    !Number.isInteger(userId) ||
    userId <= 0 ||
    !grantId.startsWith('mog_') ||
    secretPart.length < 24
  ) {
    return null;
  }
  return { userId, grantId };
}

export async function exchangeAuthorizationCodeForTokens(params: {
  repo: PlatformRepository;
  env: EdgeEnv | undefined;
  code?: string;
  codeVerifier?: string;
  redirectUri?: string;
  clientId?: string;
  clientSecret?: string;
  resource?: string;
}): Promise<
  | {
      ok: true;
      tokenResponse: {
        access_token: string;
        token_type: 'Bearer';
        expires_in: number;
        refresh_token: string;
        scope: string;
      };
    }
  | { ok: false; status: number; error: string; errorDescription: string }
> {
  const claims = await verifyAuthorizationCode(params.env, params.code);
  if (!claims || Date.now() > claims.exp) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'Authorization code is invalid or expired.'
    };
  }

  const effectiveClientId = params.clientId || claims.cid;
  if (effectiveClientId !== claims.cid) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'Authorization code was issued to a different client_id.'
    };
  }

  const client = await verifyRegisteredOAuthClient(params.env, effectiveClientId);
  if (!client) {
    return {
      ok: false,
      status: 401,
      error: 'invalid_client',
      errorDescription: 'Client authentication failed.'
    };
  }

  if (!(await verifyConfidentialSecretIfRequired(client, params.clientSecret))) {
    return {
      ok: false,
      status: 401,
      error: 'invalid_client',
      errorDescription: 'Invalid client_secret.'
    };
  }

  if (!params.redirectUri || params.redirectUri !== claims.ruri) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'redirect_uri does not match the authorization request.'
    };
  }

  if (!params.codeVerifier || !PKCE_RE.test(params.codeVerifier)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'Valid PKCE code_verifier (43-128 RFC 7636 characters) is required.'
    };
  }

  const computedChallenge = await sha256Base64Url(params.codeVerifier);
  if (!timingSafeEqualStr(computedChallenge, claims.cc)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'PKCE code_verifier does not match S256 code_challenge.'
    };
  }

  if (claims.res && params.resource) {
    const providedRes = normalizeMcpResource(params.resource);
    const expectedRes = normalizeMcpResource(claims.res) || claims.res;
    if (!providedRes || providedRes !== expectedRes) {
      return {
        ok: false,
        status: 400,
        error: 'invalid_target',
        errorDescription: 'resource parameter does not match the authorization request.'
      };
    }
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const grantId = randomToken('mog', 8);
  const accessToken = `${OAUTH_ACCESS_PREFIX}${claims.uid}.${grantId}.${randomToken('', 24)}`;
  const refreshToken = `${OAUTH_REFRESH_PREFIX}${claims.uid}.${grantId}.${randomToken('', 28)}`;
  const accessTokenHash = await sha256Hex(accessToken);
  const refreshTokenHash = await sha256Hex(refreshToken);

  const accessExpiresAt = new Date(nowMs + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
  const refreshExpiresAt = new Date(nowMs + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

  const mutated = await runAtomicUserMutation(params.repo, claims.uid, (fresh) => {
    if (fresh.status !== 'ACTIVE') {
      return { save: false, value: { ok: false as const, reason: 'inactive' } };
    }
    const used = (fresh.workspace.mcpOAuthUsedCodes ?? []).filter((u) => u.expMs > nowMs - 60_000);
    const replayed = used.find((u) => u.jti === claims.jti);
    if (replayed) {
      // RFC 6749 Section 10.5 / OAuth 2.1: revoke the grant issued from a replayed authorization code
      const grants = fresh.workspace.mcpOAuthGrants ?? [];
      const compromised = grants.find((g) => g.id === replayed.grantId);
      let didRevoke = false;
      if (compromised && !compromised.revokedAt) {
        compromised.revokedAt = nowIso;
        compromised.revokeReason = 'Revoked automatically after authorization code replay attempt.';
        didRevoke = true;
      }
      fresh.workspace.mcpOAuthUsedCodes = used;
      return { save: didRevoke, value: { ok: false as const, reason: 'replay' } };
    }

    used.push({ jti: claims.jti, grantId, expMs: claims.exp });
    fresh.workspace.mcpOAuthUsedCodes = used.slice(-100);

    const grant: McpOAuthGrant = {
      id: grantId,
      clientId: claims.cid,
      clientName: claims.cname,
      redirectUri: claims.ruri,
      tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
      ...(client.clientSecretHashPrefix ? { clientSecretHashPrefix: client.clientSecretHashPrefix } : {}),
      scopes: [...claims.sc],
      allowedBrandIds: claims.br ? [...claims.br] : null,
      resource: claims.res,
      accessTokenHash,
      refreshTokenHash,
      previousRefreshTokenHash: null,
      accessExpiresAt,
      refreshExpiresAt,
      createdAt: nowIso,
      lastUsedAt: null,
      revokedAt: null,
      revokeReason: null
    };
    const existing = Array.isArray(fresh.workspace.mcpOAuthGrants)
      ? fresh.workspace.mcpOAuthGrants
      : [];
    existing.unshift(grant);
    fresh.workspace.mcpOAuthGrants = existing.slice(0, MAX_OAUTH_GRANTS_PER_USER);

    return { save: true, value: { ok: true as const } };
  });

  if (!mutated || !mutated.value.ok) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription:
        mutated?.value.reason === 'replay'
          ? 'Authorization code was already used. Issued tokens have been revoked.'
          : 'Unable to exchange authorization code for this account.'
    };
  }

  return {
    ok: true,
    tokenResponse: {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: claims.sc.join(' ')
    }
  };
}

export async function rotateRefreshToken(params: {
  repo: PlatformRepository;
  env: EdgeEnv | undefined;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}): Promise<
  | {
      ok: true;
      tokenResponse: {
        access_token: string;
        token_type: 'Bearer';
        expires_in: number;
        refresh_token: string;
        scope: string;
      };
    }
  | { ok: false; status: number; error: string; errorDescription: string }
> {
  const raw = params.refreshToken?.trim() || '';
  const parsed = parseStructuredOAuthToken(raw, OAUTH_REFRESH_PREFIX);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'Invalid refresh_token.'
    };
  }

  const providedHash = await sha256Hex(raw);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextAccess = `${OAUTH_ACCESS_PREFIX}${parsed.userId}.${parsed.grantId}.${randomToken('', 24)}`;
  const nextRefresh = `${OAUTH_REFRESH_PREFIX}${parsed.userId}.${parsed.grantId}.${randomToken('', 28)}`;
  const nextAccessHash = await sha256Hex(nextAccess);
  const nextRefreshHash = await sha256Hex(nextRefresh);

  // Always resolve the client from the grant record itself so a confidential client cannot bypass
  // authentication by omitting client_id on refresh_token requests (SEC-10).
  const initialUser = await params.repo.getUserById(parsed.userId, { chunks: 'none' });
  const initialGrant = initialUser?.workspace.mcpOAuthGrants?.find((g) => g.id === parsed.grantId);
  if (!initialUser || initialUser.status !== 'ACTIVE' || !initialGrant) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'Invalid refresh_token.'
    };
  }
  if (params.clientId && initialGrant.clientId !== params.clientId) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: 'client_id mismatch.'
    };
  }
  // Verify client registration against primary or previous signing keys. If encryption keys were
  // rotated and APP_ENCRYPTION_KEY_PREVIOUS was already retired, fall back to the server-trusted
  // grant metadata persisted at authorization time so valid refreshes keep working while still
  // enforcing confidential client_secret verification (SEC-10).
  let resolvedClient = await verifyRegisteredOAuthClient(params.env, initialGrant.clientId);
  if (!resolvedClient) {
    const parsedFromTrustedGrant = parseVerifiedClientClaimsFromClientId(initialGrant.clientId);
    if (initialGrant.tokenEndpointAuthMethod) {
      resolvedClient = {
        clientId: initialGrant.clientId,
        clientName: initialGrant.clientName,
        redirectUris: [initialGrant.redirectUri],
        tokenEndpointAuthMethod: initialGrant.tokenEndpointAuthMethod,
        clientSecretHashPrefix:
          initialGrant.clientSecretHashPrefix ?? parsedFromTrustedGrant?.clientSecretHashPrefix,
        issuedAt: parsedFromTrustedGrant?.issuedAt ?? 0
      };
    } else if (parsedFromTrustedGrant) {
      resolvedClient = parsedFromTrustedGrant;
    }
  }
  if (!resolvedClient || !(await verifyConfidentialSecretIfRequired(resolvedClient, params.clientSecret))) {
    return {
      ok: false,
      status: 401,
      error: 'invalid_client',
      errorDescription: 'Client authentication failed.'
    };
  }

  const updated = await runAtomicUserMutation(params.repo, parsed.userId, (fresh) => {
    if (fresh.status !== 'ACTIVE') {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'Account inactive.' } };
    }
    const grant = (fresh.workspace.mcpOAuthGrants ?? []).find((g) => g.id === parsed.grantId);
    if (!grant) {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'Grant not found.' } };
    }
    if (params.clientId && grant.clientId !== params.clientId) {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'client_id mismatch.' } };
    }
    if (grant.revokedAt) {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'OAuth grant has been revoked.' } };
    }
    // OAuth 2.1 reuse detection across ALL retired generations: presenting ANY previously rotated
    // refresh token revokes the entire grant family (SEC-10).
    const retiredHashes = new Set<string>(grant.retiredRefreshTokenHashes ?? []);
    if (grant.previousRefreshTokenHash) retiredHashes.add(grant.previousRefreshTokenHash);
    let reusedRetired = false;
    for (const h of retiredHashes) {
      if (timingSafeEqualStr(providedHash, h)) {
        reusedRetired = true;
        break;
      }
    }
    if (reusedRetired) {
      grant.revokedAt = nowIso;
      grant.revokeReason = 'Revoked automatically after rotated refresh token reuse was detected.';
      return {
        save: true,
        value: {
          ok: false as const,
          error: 'invalid_grant',
          desc: 'Refresh token reuse detected. Grant revoked for security.'
        }
      };
    }
    if (!timingSafeEqualStr(providedHash, grant.refreshTokenHash)) {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'Invalid refresh_token.' } };
    }
    if (nowMs >= Date.parse(grant.refreshExpiresAt)) {
      return { save: false, value: { ok: false as const, error: 'invalid_grant', desc: 'Refresh token expired.' } };
    }

    const nextRetired = Array.isArray(grant.retiredRefreshTokenHashes)
      ? [...grant.retiredRefreshTokenHashes]
      : [];
    if (grant.previousRefreshTokenHash && !nextRetired.includes(grant.previousRefreshTokenHash)) {
      nextRetired.push(grant.previousRefreshTokenHash);
    }
    if (!nextRetired.includes(grant.refreshTokenHash)) {
      nextRetired.push(grant.refreshTokenHash);
    }
    grant.retiredRefreshTokenHashes = nextRetired;
    grant.previousRefreshTokenHash = grant.refreshTokenHash;
    grant.refreshTokenHash = nextRefreshHash;
    grant.accessTokenHash = nextAccessHash;
    grant.accessExpiresAt = new Date(nowMs + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
    grant.refreshExpiresAt = new Date(nowMs + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();
    grant.lastUsedAt = nowIso;
    return { save: true, value: { ok: true as const, scopes: grant.scopes } };
  });

  if (!updated || !updated.value.ok) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_grant',
      errorDescription: updated && !updated.value.ok ? updated.value.desc : 'Invalid refresh_token.'
    };
  }

  return {
    ok: true,
    tokenResponse: {
      access_token: nextAccess,
      token_type: 'Bearer',
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: nextRefresh,
      scope: updated.value.scopes.join(' ')
    }
  };
}

export async function verifyOAuthAccessToken(
  repo: PlatformRepository,
  rawToken: string,
  options?: UserHydrationOptions & { expectedOrigin?: string }
): Promise<{
  user: UserAccountRow;
  grant: McpOAuthGrant;
} | null> {
  const parsed = parseStructuredOAuthToken(rawToken, OAUTH_ACCESS_PREFIX);
  if (!parsed) return null;
  const user = await repo.getUserById(parsed.userId, options);
  if (!user || user.status !== 'ACTIVE') return null;
  const grant = (user.workspace.mcpOAuthGrants ?? []).find((g) => g.id === parsed.grantId);
  if (!grant || grant.revokedAt) return null;
  if (Date.now() >= Date.parse(grant.accessExpiresAt)) return null;
  if (options?.expectedOrigin && grant.resource) {
    const expectedRes = normalizeMcpResource(`${options.expectedOrigin.replace(/\/+$/, '')}/mcp`);
    const grantRes = normalizeMcpResource(grant.resource);
    if (!expectedRes || !grantRes || grantRes !== expectedRes) {
      return null;
    }
  }
  const actualHash = await sha256Hex(rawToken);
  if (!timingSafeEqualStr(actualHash, grant.accessTokenHash)) return null;
  return { user, grant };
}

export async function revokeOAuthToken(
  repo: PlatformRepository,
  rawToken: string | undefined
): Promise<boolean> {
  const token = rawToken?.trim() || '';
  const asAccess = parseStructuredOAuthToken(token, OAUTH_ACCESS_PREFIX);
  const asRefresh = asAccess ? null : parseStructuredOAuthToken(token, OAUTH_REFRESH_PREFIX);
  const target = asAccess || asRefresh;
  if (!target) return false;
  const providedHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();

  const res = await runAtomicUserMutation(repo, target.userId, (fresh) => {
    const grant = (fresh.workspace.mcpOAuthGrants ?? []).find((g) => g.id === target.grantId);
    if (!grant || grant.revokedAt) return { save: false, value: false };
    const matched =
      timingSafeEqualStr(providedHash, grant.accessTokenHash) ||
      timingSafeEqualStr(providedHash, grant.refreshTokenHash) ||
      Boolean(
        grant.previousRefreshTokenHash &&
          timingSafeEqualStr(providedHash, grant.previousRefreshTokenHash)
      );
    if (!matched) return { save: false, value: false };
    grant.revokedAt = nowIso;
    grant.revokeReason = 'Revoked via OAuth 2.1 revocation endpoint.';
    return { save: true, value: true };
  });
  return Boolean(res?.value);
}

export function presentOAuthGrant(grant: McpOAuthGrant): Record<string, unknown> {
  return {
    id: grant.id,
    clientName: grant.clientName,
    redirectUri: grant.redirectUri,
    scopes: [...grant.scopes],
    allowedBrandIds: grant.allowedBrandIds ? [...grant.allowedBrandIds] : null,
    resource: grant.resource ?? null,
    accessExpiresAt: grant.accessExpiresAt,
    refreshExpiresAt: grant.refreshExpiresAt,
    createdAt: grant.createdAt,
    lastUsedAt: grant.lastUsedAt ?? null,
    revokedAt: grant.revokedAt ?? null,
    revokeReason: grant.revokeReason ?? null,
    active: !grant.revokedAt && Date.now() < Date.parse(grant.refreshExpiresAt)
  };
}

export function buildOAuthRedirectUrl(
  baseUri: string,
  params: Record<string, string | null | undefined>
): string {
  const u = new URL(baseUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== '') {
      u.searchParams.set(k, v);
    }
  }
  return u.toString();
}

export function parseOAuthRequestBody(
  body: unknown,
  rawBody?: string,
  contentType?: string
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  if (body && typeof body === 'object' && !Array.isArray(body) && !(body instanceof Uint8Array)) {
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    }
    return out;
  }
  const ct = (contentType || '').toLowerCase();
  const str = typeof rawBody === 'string' && rawBody ? rawBody : typeof body === 'string' ? body : '';
  if (str && (ct.includes('application/x-www-form-urlencoded') || str.includes('='))) {
    const sp = new URLSearchParams(str);
    sp.forEach((v, k) => {
      out[k] = v;
    });
  }
  return out;
}
