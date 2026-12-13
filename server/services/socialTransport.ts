import { mergePostRows, storeObservedPosts } from './postInventory.js';
import { fetchJsonWithTimeout, fetchWithTimeout } from '../security/authGuard.js';
import { currentAccountKey } from './metricAccounts.js';
import type {
  BeeloftDatabase,
  Brand,
  DailyMetricField,
  DailyMetricPoint,
  EdgeEnv,
  EvolutionPostRow,
  NetworkKey,
  OAuthAppProviderKey,
  OAuthCredentialRow,
  PlatformGlobalMeta,
  PlatformRepository
} from '../types.js';

export interface OAuthProviderStatus {
  network: NetworkKey;
  providerGroup: OAuthAppProviderKey | 'direct';
  oauthSupported: boolean;
  configured: boolean;
  directInstagramConfigured?: boolean;
  instagramLoginMode?: 'unified' | 'legacy_direct' | 'none';
  source: 'env' | 'admin' | 'none';
  envHint: string;
  callbackUrl: string;
  directAuthLabel: string;
  directAuthPlaceholder: string;
  directAuthHelp: string;
  allowPublicHandle?: boolean;
}

export interface WebsiteVerificationResult {
  url: string;
  domain: string;
  reachable: boolean;
  statusCode: number;
  pageTitle: string | null;
  trackerDetected: boolean;
  keyMatched: boolean;
  trackingKey: string;
  error?: string;
}

export interface ChannelSyncSummary {
  syncedNetworks: string[];
  skippedNetworks: string[];
  /** Synced networks whose provider did not return every requested measurement (see details). */
  partialNetworks?: string[];
  details: Record<string, string>;
}

export function resolveMetaInstagramUnifiedConfigId(
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null
): { configId: string; source: 'env' | 'admin' | 'none' } {
  const envCfg = env?.META_IG_CONFIG_ID?.trim();
  if (envCfg) {
    return { configId: envCfg, source: 'env' };
  }
  const adminCfg = globalMeta?.oauthAppConfig?.meta?.configId?.trim();
  if (adminCfg) {
    return { configId: adminCfg, source: 'admin' };
  }
  return { configId: '', source: 'none' };
}

export function resolveProviderCredentials(
  provider: OAuthAppProviderKey,
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null
): { clientId: string; clientSecret: string; configId?: string; source: 'env' | 'admin' | 'none' } {
  const envMap: Record<OAuthAppProviderKey, [string | undefined, string | undefined]> = {
    meta: [env?.META_APP_ID, env?.META_APP_SECRET],
    facebook_login: [env?.FACEBOOK_LOGIN_APP_ID, env?.FACEBOOK_LOGIN_APP_SECRET],
    instagram: [env?.INSTAGRAM_APP_ID, env?.INSTAGRAM_APP_SECRET],
    threads: [env?.THREADS_APP_ID, env?.THREADS_APP_SECRET],
    google: [env?.GOOGLE_CLIENT_ID, env?.GOOGLE_CLIENT_SECRET],
    github: [env?.GITHUB_CLIENT_ID, env?.GITHUB_CLIENT_SECRET],
    tiktok: [env?.TIKTOK_CLIENT_KEY, env?.TIKTOK_CLIENT_SECRET],
    twitter: [env?.X_CLIENT_ID, env?.X_CLIENT_SECRET],
    linkedin: [env?.LINKEDIN_CLIENT_ID, env?.LINKEDIN_CLIENT_SECRET],
    pinterest: [env?.PINTEREST_APP_ID, env?.PINTEREST_APP_SECRET],
    twitch: [env?.TWITCH_CLIENT_ID, env?.TWITCH_CLIENT_SECRET]
  };
  const unifiedConfigId = provider === 'meta' ? resolveMetaInstagramUnifiedConfigId(env, globalMeta).configId : '';
  const [envId, envSecret] = envMap[provider];
  if (envId?.trim() && envSecret?.trim()) {
    return {
      clientId: envId.trim(),
      clientSecret: envSecret.trim(),
      ...(unifiedConfigId ? { configId: unifiedConfigId } : {}),
      source: 'env'
    };
  }
  const adminPair = globalMeta?.oauthAppConfig?.[provider];
  if (adminPair?.clientId?.trim() && adminPair?.clientSecret?.trim()) {
    return {
      clientId: adminPair.clientId.trim(),
      clientSecret: adminPair.clientSecret.trim(),
      ...(unifiedConfigId ? { configId: unifiedConfigId } : {}),
      source: 'admin'
    };
  }
  return {
    clientId: '',
    clientSecret: '',
    ...(unifiedConfigId ? { configId: unifiedConfigId } : {}),
    source: 'none'
  };
}

export const DEFAULT_META_GRAPH_VERSION = 'v25.0';
export const DEFAULT_GOOGLE_ADS_API_VERSION = 'v26';

export function resolveGoogleAdsApiVersion(env?: EdgeEnv): string {
  const raw = env?.GOOGLE_ADS_API_VERSION?.trim();
  if (raw && /^v\d+$/.test(raw)) return raw;
  return DEFAULT_GOOGLE_ADS_API_VERSION;
}

export function googleAdsApiUrl(path: string, env?: EdgeEnv): string {
  return `https://googleads.googleapis.com/${resolveGoogleAdsApiVersion(env)}/${path.replace(/^\/+/, '')}`;
}

export function normalizeGoogleAdsCustomerId(raw: string | null | undefined): string {
  if (!raw) return '';
  const digits = raw.replace(/^customers\//i, '').replace(/\D+/g, '');
  return /^\d{10}$/.test(digits) ? digits : '';
}

export function resolveGoogleAdsDeveloperToken(env?: EdgeEnv): string {
  return env?.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() || '';
}

export function resolveGoogleAdsLoginCustomerId(env?: EdgeEnv): string {
  return normalizeGoogleAdsCustomerId(env?.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
}

export function buildGoogleAdsHeaders(params: {
  accessToken: string;
  developerToken: string;
  loginCustomerId?: string | null;
}): Record<string, string> {
  const loginCid = normalizeGoogleAdsCustomerId(params.loginCustomerId);
  return {
    Authorization: `Bearer ${params.accessToken}`,
    'developer-token': params.developerToken,
    'Content-Type': 'application/json',
    ...(loginCid ? { 'login-customer-id': loginCid } : {})
  };
}

export interface GoogleAdsDiscoveredCustomer {
  customerId: string;
  descriptiveName: string;
  currencyCode: string;
  loginCustomerId?: string;
}

export async function runGoogleAdsSearchStream<T>(params: {
  customerId: string;
  query: string;
  accessToken: string;
  developerToken: string;
  loginCustomerId?: string | null;
  env?: EdgeEnv;
}): Promise<{ ok: true; rows: T[] } | { ok: false; status: number; message: string }> {
  const cid = normalizeGoogleAdsCustomerId(params.customerId);
  if (!cid) return { ok: false, status: 400, message: 'Invalid Google Ads customer ID' };
  type Chunk = { results?: T[]; error?: { message?: string }; fieldMask?: unknown; requestId?: unknown };
  const result = await fetchJsonWithTimeout<Chunk[] | Chunk | null>(
    googleAdsApiUrl(`customers/${cid}/googleAds:searchStream`, params.env),
    {
      method: 'POST',
      headers: buildGoogleAdsHeaders({
        accessToken: params.accessToken,
        developerToken: params.developerToken,
        loginCustomerId: params.loginCustomerId
      }),
      body: JSON.stringify({ query: params.query })
    }
  ).catch(() => null);
  if (!result) return { ok: false, status: 503, message: 'Google Ads request or response failed' };
  const { response: res, body: payload } = result;

  if (!res.ok) {
    const firstErr = Array.isArray(payload) ? payload[0]?.error?.message : payload?.error?.message;
    return {
      ok: false,
      status: res.status,
      message: firstErr || `HTTP ${res.status}`
    };
  }

  const rows: T[] = [];
  const chunks = Array.isArray(payload) ? payload : [payload];
  if (!chunks.length) return { ok: false, status: 502, message: 'Empty Google Ads stream' };
  for (const chunk of chunks) {
    // A failed chunk can follow successful results inside HTTP 200. Discard the entire stream.
    const metadataOnly = chunk?.results === undefined &&
      typeof chunk?.fieldMask === 'string' && chunk.fieldMask.trim() &&
      typeof chunk.requestId === 'string' && chunk.requestId.trim();
    if (!chunk || typeof chunk !== 'object' || chunk.error || 'partialFailureError' in chunk ||
        'partial_failure_error' in chunk || 'nextPageToken' in chunk ||
        (!Array.isArray(chunk.results) && !metadataOnly)) {
      return { ok: false, status: 502, message: 'Incomplete Google Ads stream' };
    }
    for (const row of chunk.results ?? []) rows.push(row);
  }
  return { ok: true, rows };
}

/**
 * Discovers a non-manager Google Ads client customer ID accessible by the OAuth token.
 * Checks direct accessible customers first; when an accessible customer is an MCC manager account,
 * lists its enabled non-manager child accounts using that MCC as login-customer-id.
 */
export async function discoverGoogleAdsCustomer(params: {
  accessToken: string;
  developerToken: string;
  preferredLoginCustomerId?: string | null;
  env?: EdgeEnv;
}): Promise<GoogleAdsDiscoveredCustomer | null> {
  const envLogin = normalizeGoogleAdsCustomerId(params.preferredLoginCustomerId);
  const listRes = await fetchWithTimeout(
    googleAdsApiUrl('customers:listAccessibleCustomers', params.env),
    {
      headers: buildGoogleAdsHeaders({
        accessToken: params.accessToken,
        developerToken: params.developerToken
      })
    }
  ).catch(() => null);
  if (!listRes?.ok) return null;
  const listJson = (await listRes.json().catch(() => ({}))) as { resourceNames?: string[] };
  const candidateIds = (listJson.resourceNames ?? [])
    .map((rn) => normalizeGoogleAdsCustomerId(rn))
    .filter(Boolean)
    .slice(0, 10);

  const managerIds: string[] = [];
  for (const cid of candidateIds) {
    const info = await runGoogleAdsSearchStream<{
      customer?: {
        id?: string | number;
        descriptiveName?: string;
        descriptive_name?: string;
        currencyCode?: string;
        currency_code?: string;
        manager?: boolean;
      };
    }>({
      customerId: cid,
      query:
        'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager FROM customer LIMIT 1',
      accessToken: params.accessToken,
      developerToken: params.developerToken,
      loginCustomerId: envLogin || cid,
      env: params.env
    });
    if (!info.ok || !info.rows[0]?.customer) continue;
    const c = info.rows[0].customer;
    const isManager = Boolean(c.manager);
    if (!isManager) {
      return {
        customerId: normalizeGoogleAdsCustomerId(String(c.id ?? cid)) || cid,
        descriptiveName: (c.descriptiveName || c.descriptive_name || `Google Ads ${cid}`).trim(),
        currencyCode: (c.currencyCode || c.currency_code || '').trim().toUpperCase(),
        ...(envLogin && envLogin !== cid ? { loginCustomerId: envLogin } : {})
      };
    }
    managerIds.push(cid);
  }

  for (const mccId of envLogin ? [envLogin, ...managerIds.filter((id) => id !== envLogin)] : managerIds) {
    const children = await runGoogleAdsSearchStream<{
      customerClient?: {
        id?: string | number;
        descriptiveName?: string;
        descriptive_name?: string;
        currencyCode?: string;
        currency_code?: string;
        manager?: boolean;
        status?: string;
      };
      customer_client?: {
        id?: string | number;
        descriptiveName?: string;
        descriptive_name?: string;
        currencyCode?: string;
        currency_code?: string;
        manager?: boolean;
        status?: string;
      };
    }>({
      customerId: mccId,
      query:
        "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED' LIMIT 10",
      accessToken: params.accessToken,
      developerToken: params.developerToken,
      loginCustomerId: mccId,
      env: params.env
    });
    if (!children.ok) continue;
    for (const row of children.rows) {
      const cc = row.customerClient ?? row.customer_client;
      if (!cc || cc.manager) continue;
      const childId = normalizeGoogleAdsCustomerId(String(cc.id ?? ''));
      if (!childId) continue;
      return {
        customerId: childId,
        descriptiveName: (cc.descriptiveName || cc.descriptive_name || `Google Ads ${childId}`).trim(),
        currencyCode: (cc.currencyCode || cc.currency_code || '').trim().toUpperCase(),
        loginCustomerId: mccId
      };
    }
  }

  return null;
}

export interface GoogleBusinessDiscoveredLocation {
  locationName: string;
  title: string;
}

/**
 * Discovers the first verified/accessible Google Business Profile location (`locations/{id}`)
 * using the Account Management API v1 and Business Information API v1.
 */
export async function discoverGoogleBusinessLocation(
  accessToken: string
): Promise<GoogleBusinessDiscoveredLocation | null> {
  const accRes = await fetchWithTimeout('https://mybusinessaccountmanagement.googleapis.com/v1/accounts', {
    headers: { Authorization: `Bearer ${accessToken}` }
  }).catch(() => null);
  if (!accRes?.ok) return null;
  const accJson = (await accRes.json().catch(() => ({}))) as {
    accounts?: Array<{ name?: string; accountName?: string }>;
  };
  for (const acc of (accJson.accounts ?? []).slice(0, 5)) {
    if (!acc.name) continue;
    const locRes = await fetchWithTimeout(
      `https://mybusinessbusinessinformation.googleapis.com/v1/${acc.name}/locations?readMask=name,title&pageSize=10`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    ).catch(() => null);
    if (!locRes?.ok) continue;
    const locJson = (await locRes.json().catch(() => ({}))) as {
      locations?: Array<{ name?: string; title?: string }>;
    };
    const first = locJson.locations?.find((l) => Boolean(l?.name));
    if (first?.name) {
      return {
        locationName: first.name,
        title: (first.title || acc.accountName || first.name).trim()
      };
    }
  }
  return null;
}

export function resolveTikTokAdsCredentials(env?: EdgeEnv): {
  appId: string;
  secret: string;
  configured: boolean;
} {
  const appId = env?.TIKTOK_ADS_APP_ID?.trim() || '';
  const secret = env?.TIKTOK_ADS_APP_SECRET?.trim() || '';
  return { appId, secret, configured: Boolean(appId && secret) };
}

export const DEFAULT_LINKEDIN_API_VERSION = '202505';

export function resolveLinkedInApiVersion(env?: EdgeEnv): string {
  const raw = env?.LINKEDIN_API_VERSION?.trim();
  if (raw && /^\d{6}$/.test(raw)) return raw;
  return DEFAULT_LINKEDIN_API_VERSION;
}

export function resolveLinkedInCommunityCredentials(env?: EdgeEnv): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  const clientId = env?.LINKEDIN_COMMUNITY_CLIENT_ID?.trim() || '';
  const clientSecret = env?.LINKEDIN_COMMUNITY_CLIENT_SECRET?.trim() || '';
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

export async function discoverLinkedInOrganization(
  accessToken: string,
  env?: EdgeEnv
): Promise<{ orgUrn: string; name: string } | null> {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Linkedin-Version': resolveLinkedInApiVersion(env),
    'X-Restli-Protocol-Version': '2.0.0'
  };
  const aclRes = await fetchWithTimeout(
    'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
    { headers }
  ).catch(() => null);
  if (!aclRes?.ok) return null;
  const aclJson = (await aclRes.json().catch(() => ({}))) as {
    elements?: Array<{ organization?: string }>;
  };
  const orgUrn = aclJson.elements?.find((el) => el.organization?.startsWith('urn:li:organization:'))?.organization;
  if (!orgUrn) return null;
  const orgId = orgUrn.split(':').pop() || '';
  let name = orgUrn;
  if (orgId) {
    const orgRes = await fetchWithTimeout(`https://api.linkedin.com/rest/organizations/${encodeURIComponent(orgId)}`, {
      headers
    }).catch(() => null);
    if (orgRes?.ok) {
      const orgJson = (await orgRes.json().catch(() => ({}))) as { localizedName?: string; vanityName?: string };
      name = (orgJson.localizedName || orgJson.vanityName || orgUrn).trim();
    }
  }
  return { orgUrn, name };
}

// Authoritative Meta Marketing API offset=1 currencies (no subunit multiplication).
// Reference: https://developers.facebook.com/documentation/ads-commerce/marketing-api/currencies
// All other Meta-supported currencies (including USD, EUR, GBP, BHD, JOD) use offset=100.
const META_OFFSET_ONE_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'COP',
  'CRC',
  'DJF',
  'GNF',
  'HUF',
  'IDR',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'TWD',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF'
]);

export function resolveMetaGraphVersion(env?: EdgeEnv): string {
  const raw = env?.META_GRAPH_API_VERSION?.trim();
  if (raw && /^v\d+\.\d+$/.test(raw)) return raw;
  return DEFAULT_META_GRAPH_VERSION;
}

export function getMetaGraphBase(env?: EdgeEnv): string {
  return `https://graph.facebook.com/${resolveMetaGraphVersion(env)}`;
}

/**
 * Instagram API with Instagram Login (graph.instagram.com) follows the Graph API version scheme.
 * It uses INSTAGRAM_GRAPH_API_VERSION when set, otherwise the configured Meta Graph version, so a
 * direct-login token is never pinned to a different version than the rest of the Meta connectors.
 */
export function resolveInstagramGraphVersion(env?: EdgeEnv): string {
  const raw = env?.INSTAGRAM_GRAPH_API_VERSION?.trim();
  if (raw && /^v\d+\.\d+$/.test(raw)) return raw;
  return resolveMetaGraphVersion(env);
}

export function getInstagramGraphBase(env?: EdgeEnv): string {
  return `https://graph.instagram.com/${resolveInstagramGraphVersion(env)}`;
}

export function metaGraphUrl(path: string, env?: EdgeEnv): string {
  const clean = path.replace(/^\/+/, '');
  return `${getMetaGraphBase(env)}/${clean}`;
}

export function getMetaCurrencyOffset(currency?: string | null): number {
  const code = (currency || 'USD').trim().toUpperCase();
  if (META_OFFSET_ONE_CURRENCIES.has(code)) return 1;
  return 100;
}

export function getCurrencyMinorUnitDivisor(currency?: string | null): number {
  return getMetaCurrencyOffset(currency);
}

export function resolveInstagramGraphContext(
  cred: OAuthCredentialRow,
  env?: EdgeEnv
): {
  isDirectIg: boolean;
  rawToken: string;
  graphBase: string;
  targetNode: string;
} {
  const isDirectIg = cred.accessToken.startsWith('igdirect:');
  const rawToken = isDirectIg ? cred.accessToken.slice('igdirect:'.length) : cred.accessToken;
  const graphBase = isDirectIg ? getInstagramGraphBase(env) : getMetaGraphBase(env);
  const targetNode = isDirectIg ? 'me' : encodeURIComponent(cred.accountId || '');
  return { isDirectIg, rawToken, graphBase, targetNode };
}

export function listOAuthProviderStatuses(
  env?: EdgeEnv,
  globalMeta?: PlatformGlobalMeta | null,
  origin = 'https://voution.com'
): OAuthProviderStatus[] {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const meta = resolveProviderCredentials('meta', env, globalMeta);
  const igUnified = resolveMetaInstagramUnifiedConfigId(env, globalMeta);
  const igDirect = resolveProviderCredentials('instagram', env, globalMeta);
  const hasUnifiedIg = meta.source !== 'none' && Boolean(igUnified.configId);
  const threads = resolveProviderCredentials('threads', env, globalMeta);
  const google = resolveProviderCredentials('google', env, globalMeta);
  const tiktok = resolveProviderCredentials('tiktok', env, globalMeta);
  const twitter = resolveProviderCredentials('twitter', env, globalMeta);
  const linkedin = resolveProviderCredentials('linkedin', env, globalMeta);
  const pinterest = resolveProviderCredentials('pinterest', env, globalMeta);
  const twitch = resolveProviderCredentials('twitch', env, globalMeta);

  const cb = (net: NetworkKey) => `${cleanOrigin}/api/v2/oauth/${net}/callback`;

  return [
    {
      network: 'web',
      providerGroup: 'direct',
      oauthSupported: false,
      configured: true,
      source: 'env',
      envHint: 'First-party tracker.js',
      callbackUrl: `${cleanOrigin}/s/collect`,
      directAuthLabel: 'Website domain',
      directAuthPlaceholder: 'https://your-site.com',
      directAuthHelp: 'Install tracker.js in your site <head> and verify live.'
    },
    {
      network: 'instagram',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none' || igDirect.source !== 'none',
      directInstagramConfigured: hasUnifiedIg || igDirect.source !== 'none',
      instagramLoginMode: hasUnifiedIg ? 'unified' : igDirect.source !== 'none' ? 'legacy_direct' : 'none',
      source: meta.source !== 'none' ? meta.source : igDirect.source,
      envHint: 'META_APP_ID / META_IG_CONFIG_ID',
      callbackUrl: cb('instagram'),
      directAuthLabel: 'Meta Graph API Access Token',
      directAuthPlaceholder: 'EAAG... (Long-Lived User, SUAT, or Page Token)',
      directAuthHelp: 'Connect via Meta Unified Login (no Facebook Page required) or via Facebook Page.'
    },
    {
      network: 'facebook',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none',
      source: meta.source,
      envHint: 'META_APP_ID + META_APP_SECRET',
      callbackUrl: cb('facebook'),
      directAuthLabel: 'Meta Page / User Access Token',
      directAuthPlaceholder: 'EAAG... (Page Access Token)',
      directAuthHelp: 'Verifies your Facebook Page, fan count, daily impressions, and published posts.'
    },
    {
      network: 'metaAds',
      providerGroup: 'meta',
      oauthSupported: true,
      configured: meta.source !== 'none',
      source: meta.source,
      envHint: 'META_APP_ID + META_APP_SECRET',
      callbackUrl: cb('metaAds'),
      directAuthLabel: 'Meta Marketing API Access Token',
      directAuthPlaceholder: 'EAAG... (with ads_read scope)',
      directAuthHelp: 'Auto-discovers your Meta Ad Account, 30d daily spend/impressions/clicks, and active campaigns.'
    },
    {
      network: 'threads',
      providerGroup: 'threads',
      oauthSupported: true,
      configured: threads.source !== 'none',
      source: threads.source,
      envHint: 'THREADS_APP_ID + THREADS_APP_SECRET',
      callbackUrl: cb('threads'),
      directAuthLabel: 'Threads OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Threads account.'
    },
    {
      network: 'youtube',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('youtube'),
      directAuthLabel: 'YouTube Data API v3 Key (AIza...) or Google OAuth Token',
      directAuthPlaceholder: 'AIzaSy... (or Google ya29... OAuth token)',
      directAuthHelp: 'Enter your real @channel handle + YouTube Data API v3 Key (or Google OAuth2) to pull real subscribers, views, and videos.'
    },
    {
      network: 'gmb',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('gmb'),
      directAuthLabel: 'Google OAuth2 Access Token',
      directAuthPlaceholder: 'ya29... (business.manage scope)',
      directAuthHelp: 'Verifies your Google Business Profile account via Google OAuth2.'
    },
    {
      network: 'googleAds',
      providerGroup: 'google',
      oauthSupported: true,
      configured: google.source !== 'none',
      source: google.source,
      envHint: 'GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET',
      callbackUrl: cb('googleAds'),
      directAuthLabel: 'Google OAuth2 Access Token',
      directAuthPlaceholder: 'ya29... (adwords scope)',
      directAuthHelp: 'Verifies your Google Ads account via Google OAuth2.'
    },
    {
      network: 'tiktok',
      providerGroup: 'tiktok',
      oauthSupported: true,
      configured: tiktok.source !== 'none',
      source: tiktok.source,
      envHint: 'TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET',
      callbackUrl: cb('tiktok'),
      directAuthLabel: 'TikTok Open API Access Token',
      directAuthPlaceholder: 'act.... (user.info.stats + video.list + video.publish + video.upload)',
      directAuthHelp: 'Pulls real followers, total likes, and recent TikTok video views & engagement.'
    },
    {
      network: 'tiktokAds',
      providerGroup: 'tiktok',
      oauthSupported: true,
      configured: tiktok.source !== 'none',
      source: tiktok.source,
      envHint: 'TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET',
      callbackUrl: cb('tiktokAds'),
      directAuthLabel: 'TikTok Ads Access Token',
      directAuthPlaceholder: 'Paste TikTok Business Access Token',
      directAuthHelp: 'Verifies your TikTok Business account credentials.'
    },
    {
      network: 'twitter',
      providerGroup: 'twitter',
      oauthSupported: true,
      configured: twitter.source !== 'none',
      source: twitter.source,
      envHint: 'X_CLIENT_ID + X_CLIENT_SECRET',
      callbackUrl: cb('twitter'),
      directAuthLabel: 'X (Twitter) OAuth2 Bearer or User Token',
      directAuthPlaceholder: 'AAAA... (Bearer Token) or OAuth2 User Token',
      directAuthHelp: 'Pulls real followers, recent tweets, impressions, likes, and retweets via X API v2.'
    },
    {
      network: 'linkedin',
      providerGroup: 'linkedin',
      oauthSupported: true,
      configured: linkedin.source !== 'none',
      source: linkedin.source,
      envHint: 'LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET',
      callbackUrl: cb('linkedin'),
      directAuthLabel: 'LinkedIn OAuth2 Access Token',
      directAuthPlaceholder: 'AQV... (openid profile w_member_social)',
      directAuthHelp: 'Verifies your LinkedIn profile via LinkedIn OAuth2 and enables live publishing.'
    },
    {
      network: 'bluesky',
      providerGroup: 'direct',
      oauthSupported: false,
      configured: true,
      source: 'env',
      envHint: 'AT Protocol (Live Public + App Password)',
      callbackUrl: 'https://bsky.social/xrpc/com.atproto.server.createSession',
      directAuthLabel: 'Bluesky App Password (optional for read-only analytics)',
      directAuthPlaceholder: 'xxxx-xxxx-xxxx-xxxx (leave empty for public read-only sync)',
      directAuthHelp: 'Works live right away: enter your real handle (e.g. name.bsky.social). Add an App Password to also publish live posts.',
      allowPublicHandle: true
    },
    {
      network: 'pinterest',
      providerGroup: 'pinterest',
      oauthSupported: true,
      configured: pinterest.source !== 'none',
      source: pinterest.source,
      envHint: 'PINTEREST_APP_ID + PINTEREST_APP_SECRET',
      callbackUrl: cb('pinterest'),
      directAuthLabel: 'Pinterest OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Pinterest account.'
    },
    {
      network: 'twitch',
      providerGroup: 'twitch',
      oauthSupported: true,
      configured: twitch.source !== 'none',
      source: twitch.source,
      envHint: 'TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET',
      callbackUrl: cb('twitch'),
      directAuthLabel: 'Twitch OAuth2',
      directAuthPlaceholder: '',
      directAuthHelp: 'Sign in directly with your Twitch account.'
    }
  ];
}

export function upsertDailyPoint(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  date: string,
  patch: Partial<Omit<DailyMetricPoint, 'date' | 'invalid'>>
): void {
  const blogKey = String(blogId);
  if (!workspace.metricsSeries[blogKey]) {
    workspace.metricsSeries[blogKey] = {};
  }
  if (!workspace.metricsSeries[blogKey][network]) {
    workspace.metricsSeries[blogKey][network] = [];
  }
  const list = workspace.metricsSeries[blogKey][network];
  // The write key is brand, network, provider account and date: a row measured for a former account
  // is never overwritten or extended by the account that is connected now.
  const accountKey = currentAccountKey(workspace, blogId, network);
  let pt = list.find((item) => item.date === date && (item.accountId ?? accountKey) === accountKey);
  if (!pt) {
    pt = { date, impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0 };
    list.push(pt);
  }
  if (accountKey && pt.accountId === undefined) pt.accountId = accountKey;
  const measured: DailyMetricField[] = [];
  if (typeof patch.impressions === 'number') {
    pt.impressions = Math.max(0, Math.round(patch.impressions));
    measured.push('impressions');
  }
  if (typeof patch.reach === 'number') {
    pt.reach = Math.max(0, Math.round(patch.reach));
    measured.push('reach');
  }
  if (typeof patch.followers === 'number' && Number.isFinite(patch.followers)) {
    // A profile count is an observation of the day it was read, measured zero included.
    pt.followers = Math.max(0, Math.round(patch.followers));
    pt.followersObserved = true;
  }
  if (typeof patch.interactions === 'number') {
    pt.interactions = Math.max(0, Math.round(patch.interactions));
    measured.push('interactions');
  }
  if (typeof patch.clicks === 'number') {
    pt.clicks = Math.max(0, Math.round(patch.clicks));
    measured.push('clicks');
  }
  // A freshly written dated measurement replaces a value that was flagged invalid by the audit migration.
  if (pt.invalid && measured.length > 0) {
    const remaining = pt.invalid.filter((field) => !measured.includes(field));
    if (remaining.length > 0) pt.invalid = remaining;
    else delete pt.invalid;
  }
  list.sort((a, b) => a.date.localeCompare(b.date));
}

export function upsertTopPosts(workspace: BeeloftDatabase, incoming: EvolutionPostRow[]): void {
  if (incoming.length === 0) return;
  // Identity is (brand, account, network, provider post) and retention is per brand and channel:
  // see postInventory. Ranking happens at read time on a comparable basis (presentPostRows).
  const groups = new Map<string, EvolutionPostRow[]>();
  for (const row of incoming) {
    const key = `${row.blogId}|${row.network}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  for (const rows of groups.values()) {
    const brand = workspace.brands.find((b) => b.blogId === rows[0].blogId);
    if (brand) storeObservedPosts(workspace, brand, rows[0].network, rows);
    else mergePostRows(workspace, rows);
  }
}

/**
 * Seeds the connect-day row. `followersCount` is the profile count the provider returned during
 * the connect flow, or null when it returned none: an unknown count is never stored as zero, so the
 * first measured count cannot later be read as audience growth.
 */
export function recordInitialMetricSnapshot(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey,
  followersCount: number | null = null
): void {
  const today = new Date().toISOString().slice(0, 10);
  if (network !== 'web' && (followersCount === null || !Number.isFinite(followersCount))) {
    upsertDailyPoint(workspace, brand.blogId, network, today, {});
    const accountKey = currentAccountKey(workspace, brand.blogId, network);
    const pt = workspace.metricsSeries[String(brand.blogId)]?.[network]?.find(
      (item) => item.date === today && (item.accountId ?? accountKey) === accountKey
    );
    if (pt && pt.followersObserved !== true) pt.followersObserved = false;
    return;
  }
  const blogKey = String(brand.blogId);
  const count = followersCount ?? 0;
  if (!workspace.metricsSeries[blogKey]?.[network]?.length) {
    upsertDailyPoint(workspace, brand.blogId, network, today, { followers: count });
  } else if (count > 0) {
    upsertDailyPoint(workspace, brand.blogId, network, today, { followers: count });
  }
}

/** A provider number, or undefined when the field was not returned (never coerced to zero). */
export function returnedNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

// JWT claims are a scheduling hint only, never an authentication decision.
export function blueskyExpiry(token: string): string {
  const now = Date.now();
  try {
    const segment = token.split('.')[1];
    if (segment) {
      const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
      const expSec = JSON.parse(atob(padded))?.exp;
      if (typeof expSec === 'number' && Number.isFinite(expSec) && expSec > 0) {
        return new Date(Math.min(expSec * 1000, now + 7200000)).toISOString();
      }
    }
  } catch { /* Opaque session token */ }
  return new Date(now + 3600000).toISOString();
}

type RefreshRequest = { repo: PlatformRepository; env?: EdgeEnv; cred: OAuthCredentialRow };
const refreshes = new WeakMap<PlatformRepository, Map<string, Promise<OAuthCredentialRow>>>();

export async function ensureFreshOAuthCredential(params: RefreshRequest): Promise<OAuthCredentialRow> {
  const { repo, cred } = params;
  const direct = cred.network === 'threads' ||
    (cred.network === 'instagram' && cred.accessToken.startsWith('igdirect:'));
  const remaining = Date.parse(cred.expiresAt || '') - Date.now();
  if (!cred.expiresAt && !(cred.network === 'bluesky' && cred.refreshToken)) return cred;
  if (remaining > (direct ? 30 * 60_000 : 5 * 60_000)) return cred;
  if (!direct && !cred.refreshToken) {
    if (remaining > 0) return cred;
    throw new Error('Channel authorization expired. Reconnect the channel.');
  }
  const key = cred.blogId + ':' + cred.network;
  const locks = refreshes.get(repo) ?? new Map<string, Promise<OAuthCredentialRow>>();
  refreshes.set(repo, locks);
  const existing = locks.get(key);
  if (existing) {
    const result = await existing;
    if (result.accountId !== cred.accountId || result.userId !== cred.userId) throw new Error('Channel changed during refresh.');
    return result;
  }
  const task = refreshCredential(params, direct).finally(() => locks.delete(key));
  locks.set(key, task);
  return task;
}

async function refreshCredential({ repo, cred, env }: RefreshRequest, direct: boolean): Promise<OAuthCredentialRow> {
  const stored = await repo.getOAuthCredential(cred.blogId, cred.network);
  if (!stored || stored.accountId !== cred.accountId || stored.userId !== cred.userId) {
    throw new Error('Channel changed during refresh.');
  }
  if (stored.accessToken !== cred.accessToken || stored.refreshToken !== cred.refreshToken) return stored;
  const refreshToken = cred.refreshToken || '';
  try {
    const globalMeta = await repo.getGlobalMeta();
    let nextAccess = '';
    let nextRefresh = cred.refreshToken;
    let expiresInSec = 3600;

    if (direct) {
      const instagram = cred.network === 'instagram';
      const endpoint = instagram ? 'https://graph.instagram.com/refresh_access_token'
        : 'https://graph.threads.net/refresh_access_token';
      const query = new URLSearchParams({
        grant_type: instagram ? 'ig_refresh_token' : 'th_refresh_token',
        access_token: instagram ? cred.accessToken.slice('igdirect:'.length) : cred.accessToken
      });
      const res = await fetchWithTimeout(endpoint + '?' + query, { redirect: 'manual' });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel?.().catch(() => {});
      } else if (res.ok) {
        const data = await res.json() as { access_token?: string; expires_in?: number };
        if (data.access_token) nextAccess = (instagram ? 'igdirect:' : '') + data.access_token;
        expiresInSec = data.expires_in || 5184000;
      }
    } else if (cred.network === 'linkedin') {
      const community = resolveLinkedInCommunityCredentials(env);
      const app = community.configured ? community : resolveProviderCredentials('linkedin', env, globalMeta);
      if (app.clientId && app.clientSecret) {
        const res = await fetchWithTimeout('https://www.linkedin.com/oauth/v2/accessToken', {
          method: 'POST', redirect: 'manual', body: new URLSearchParams({
            grant_type: 'refresh_token', client_id: app.clientId, client_secret: app.clientSecret,
            refresh_token: refreshToken
          })
        });
        if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
          await res.body?.cancel?.().catch(() => {});
        } else if (res.ok) {
          const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
          nextAccess = data.access_token || '';
          nextRefresh = data.refresh_token || refreshToken;
          expiresInSec = data.expires_in || 5184000;
        }
      }
    } else if (cred.network === 'youtube' || cred.network === 'gmb' || cred.network === 'googleAds') {
      const gg = resolveProviderCredentials('google', env, globalMeta);
      if (gg.clientId && gg.clientSecret) {
        const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: gg.clientId,
            client_secret: gg.clientSecret,
            refresh_token: refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            expiresInSec = j.expires_in || 3600;
          }
        }
      }
    } else if (cred.network === 'twitter') {
      const tw = resolveProviderCredentials('twitter', env, globalMeta);
      if (tw.clientId && tw.clientSecret) {
        const basic = btoa(`${tw.clientId}:${tw.clientSecret}`);
        const res = await fetchWithTimeout('https://api.twitter.com/2/oauth2/token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            refresh_token: refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 7200;
          }
        }
      }
    } else if (cred.network === 'tiktok' || cred.network === 'tiktokAds') {
      const tt = resolveProviderCredentials('tiktok', env, globalMeta);
      if (tt.clientId && tt.clientSecret) {
        const res = await fetchWithTimeout('https://open.tiktokapis.com/v2/oauth/token/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_key: tt.clientId,
            client_secret: tt.clientSecret,
            refresh_token: refreshToken,
            grant_type: 'refresh_token'
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 86400;
          }
        }
      }
    } else if (cred.network === 'pinterest') {
      const pi = resolveProviderCredentials('pinterest', env, globalMeta);
      if (pi.clientId && pi.clientSecret) {
        const basic = btoa(`${pi.clientId}:${pi.clientSecret}`);
        const res = await fetchWithTimeout('https://api.pinterest.com/v5/oauth/token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 2592000;
          }
        }
      }
    } else if (cred.network === 'twitch') {
      const tv = resolveProviderCredentials('twitch', env, globalMeta);
      if (tv.clientId && tv.clientSecret) {
        const res = await fetchWithTimeout('https://id.twitch.tv/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: tv.clientId,
            client_secret: tv.clientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken
          })
        });
        if (res.ok) {
          const j = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
          if (j.access_token) {
            nextAccess = j.access_token;
            if (j.refresh_token) nextRefresh = j.refresh_token;
            expiresInSec = j.expires_in || 14400;
          }
        }
      }
    } else if (cred.network === 'bluesky' && refreshToken) {
      const res = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.server.refreshSession', {
        method: 'POST',
        headers: { Authorization: `Bearer ${refreshToken}` }
      });
      if (res.ok) {
        const j = (await res.json()) as { accessJwt?: string; refreshJwt?: string };
        if (j.accessJwt) {
          nextAccess = j.accessJwt;
          if (j.refreshJwt) nextRefresh = j.refreshJwt;
          expiresInSec = 7200;
        }
      }
    }

    if (nextAccess) {
      const updated: OAuthCredentialRow = {
        ...cred,
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expiresAt: cred.network === 'bluesky' ? blueskyExpiry(nextAccess) : new Date(Date.now() + expiresInSec * 1000).toISOString(),
        updatedAt: new Date().toISOString()
      };
      await repo.saveOAuthCredential(updated, cred);
      return updated;
    }
  } catch {
    // Never propagate a provider URL or token in a refresh error.
  }
  throw new Error('Channel token refresh failed. Retry or reconnect the channel.');
}
