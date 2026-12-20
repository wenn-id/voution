import { fetchJsonWithTimeout, fetchWithTimeout } from '../security/authGuard.js';
import { resolveBrandAccess } from '../security/brandAccess.js';
import { randomToken, sha256Base64Url, sha256Hex } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { mergeSyncedBrandState, syncSingleChannel } from './socialSync.js';
import { importsMetric } from './metricCoverage.js';
import { beginMetricAccount } from './metricAccounts.js';
import { ensureBrandConnectionMap } from '../workspaceTemplate.js';

const DISCORD_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'canary.discord.com',
  'ptb.discord.com'
]);

const channelConnectLocks = new Map<string, Promise<void>>();

async function withChannelConnectLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = channelConnectLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  channelConnectLocks.set(key, current);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (channelConnectLocks.get(key) === current) {
      channelConnectLocks.delete(key);
    }
  }
}

export function parseDiscordWebhookUrl(
  raw: string
): { cleanUrl: string; webhookId: string } | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password || u.port) return null;
    if (!DISCORD_WEBHOOK_HOSTS.has(u.hostname.toLowerCase())) return null;
    const match = u.pathname.match(
      /^\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,25})\/([A-Za-z0-9_-]{20,128})\/?$/
    );
    if (!match) return null;
    return {
      cleanUrl: `https://${u.hostname.toLowerCase()}/api/webhooks/${match[1]}/${match[2]}`,
      webhookId: match[1]
    };
  } catch {
    return null;
  }
}

export function isValidTelegramBotToken(raw: string): boolean {
  return /^\d{6,15}:[A-Za-z0-9_-]{20,100}$/.test(raw.trim());
}
import {
  discoverGoogleAdsCustomer,
  discoverGoogleBusinessLocation,
  discoverLinkedInOrganization,
  getInstagramGraphBase,
  metaGraphUrl,
  blueskyExpiry,
  normalizeGoogleAdsCustomerId,
  recordInitialMetricSnapshot,
  resolveGoogleAdsDeveloperToken,
  resolveGoogleAdsLoginCustomerId,
  resolveLinkedInCommunityCredentials,
  resolveTikTokAdsCredentials,
  returnedNumber,
  resolveMetaGraphVersion,
  resolveMetaInstagramUnifiedConfigId,
  resolveProviderCredentials
} from './socialTransport.js';
import type {
  BeeloftDatabase,
  Brand,
  EdgeEnv,
  NetworkKey,
  OAuthCredentialRow,
  PlatformRepository,
  UserAccountRow
} from '../types.js';

function escapeHtmlAttr(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * External same-origin popup bridge script served at GET /api/v2/oauth/bridge.js (SEC-18) so the
 * OAuth callback bridge works cleanly under strict `script-src 'self'` CSP with no inline scripts.
 */
export const OAUTH_POPUP_BRIDGE_SCRIPT = `(function () {
  var el = document.getElementById('voution-oauth-bridge');
  if (!el) return;
  var rawPayload = el.getAttribute('data-payload') || '{}';
  var origin = el.getAttribute('data-origin') || window.location.origin;
  var fallback = el.getAttribute('data-fallback') || '/brands/connections';
  var msg = null;
  try { msg = JSON.parse(rawPayload); } catch (_) { msg = null; }
  try {
    if (msg && window.opener && !window.opener.closed) {
      window.opener.postMessage(msg, origin);
      window.close();
      setTimeout(function () { window.close(); }, 180);
      return;
    }
  } catch (_) {}
  if (fallback.indexOf(origin + '/') === 0 || fallback.charAt(0) === '/') {
    window.location.replace(fallback);
  }
})();
`;

export function buildOAuthPopupBridgeHtml(params: {
  origin: string;
  ok: boolean;
  network: string;
  accountHandle?: string | null;
  error?: string;
  fallbackRedirectUrl: string;
}): string {
  const payload = JSON.stringify({
    type: 'bm-oauth-result',
    ok: params.ok,
    network: params.network,
    accountHandle: params.accountHandle || null,
    error: params.error || null
  });
  const targetOrigin = params.origin.replace(/\/+$/, '');
  const statusText = params.ok
    ? `Connected ${params.network}${params.accountHandle ? ` (${params.accountHandle})` : ''}. Closing window...`
    : `Authorization did not complete. Returning to Voution...`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Voution Authorization</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0c10; color: #f5f7fa; font-family: system-ui, -apple-system, sans-serif; }
    .box { max-width: 360px; text-align: center; padding: 24px; border-radius: 16px; background: #141720; border: 1px solid #262b3a; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #cbd2df; }
  </style>
</head>
<body>
  <div id="voution-oauth-bridge" class="box" data-payload="${escapeHtmlAttr(payload)}" data-origin="${escapeHtmlAttr(targetOrigin)}" data-fallback="${escapeHtmlAttr(params.fallbackRedirectUrl)}"><p>${escapeHtmlAttr(statusText)}</p></div>
  <script src="/api/v2/oauth/bridge.js" defer></script>
</body>
</html>`;
}

const NO_INSTAGRAM_ACCOUNT_ERROR =
  'No Instagram professional account is linked to the Facebook Pages shared in this login. Link an Instagram Business or Creator account to a Page (or select it in the Meta prompt) and retry.';
const INSTAGRAM_DISCOVERY_FAILED_ERROR =
  'Meta did not return the Instagram account for this login, so the channel was not connected. Retry the connection.';

async function discoverUnifiedInstagramAccount(
  accessToken: string,
  env?: EdgeEnv
): Promise<{ id: string; username?: string; name?: string; followersCount: number | null } | null> {
  const res = await fetchWithTimeout(
    metaGraphUrl('me/assigned_instagram_accounts?fields=id,username,name,followers_count', env),
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) return null;
  const json = (await res.json().catch(() => ({}))) as {
    data?: Array<{ id?: string; username?: string; name?: string; followers_count?: number }>;
  };
  const first = json.data?.find((item) => Boolean(item?.id));
  if (!first?.id) return null;

  let username = first.username;
  let followersCount: number | null = returnedNumber(first.followers_count) ?? null;
  if (!username || followersCount === null) {
    const detailRes = await fetchWithTimeout(
      metaGraphUrl(`${encodeURIComponent(first.id)}?fields=id,username,followers_count`, env),
      { headers: { Authorization: `Bearer ${accessToken}` } }
    ).catch(() => null);
    if (detailRes?.ok) {
      const detail = (await detailRes.json().catch(() => ({}))) as {
        username?: string;
        followers_count?: number;
      };
      if (detail.username) username = detail.username;
      if (typeof detail.followers_count === 'number') followersCount = detail.followers_count;
    }
  }
  return {
    id: String(first.id),
    username,
    name: first.name,
    followersCount
  };
}

export async function buildOAuthAuthorizeUrl(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  network: NetworkKey;
  origin: string;
  mode?: 'popup' | 'redirect';
  authMethod?: 'instagram' | 'facebook';
}): Promise<{ authorizeUrl: string; state: string } | { error: string }> {
  const { env, network, origin, userId, blogId, repo } = params;
  const globalMeta = await repo.getGlobalMeta();
  const callbackUri = `${origin.replace(/\/+$/, '')}/api/v2/oauth/${network}/callback`;
  const isPopup = params.mode === 'popup';
  const isIgDirectRequest = network === 'instagram' && params.authMethod === 'instagram';
  const metaCreds = isIgDirectRequest ? resolveProviderCredentials('meta', env, globalMeta) : null;
  const igUnified = isIgDirectRequest ? resolveMetaInstagramUnifiedConfigId(env, globalMeta) : { configId: '', source: 'none' as const };
  const useUnifiedIg = Boolean(isIgDirectRequest && metaCreds?.clientId && metaCreds?.clientSecret && igUnified.configId);
  const statePrefix = isPopup
    ? useUnifiedIg
      ? 'oaspigun'
      : isIgDirectRequest
        ? 'oaspig'
        : 'oasp'
    : useUnifiedIg
      ? 'oasigun'
      : isIgDirectRequest
        ? 'oasig'
        : 'oas';
  const state = randomToken(statePrefix, 16);
  let codeVerifier: string | null = null;
  let authorizeUrl = '';

  if (isIgDirectRequest) {
    if (useUnifiedIg && metaCreds) {
      const u = new URL(`https://www.facebook.com/${resolveMetaGraphVersion(env)}/dialog/oauth`);
      u.searchParams.set('client_id', metaCreds.clientId);
      u.searchParams.set('redirect_uri', callbackUri);
      u.searchParams.set('config_id', igUnified.configId);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('override_default_response_type', 'true');
      u.searchParams.set('state', state);
      if (isPopup) u.searchParams.set('display', 'popup');
      authorizeUrl = u.toString();
    } else {
      const ig = resolveProviderCredentials('instagram', env, globalMeta);
      if (!ig.clientId || !ig.clientSecret) {
        return {
          error:
            'Instagram direct login is not activated yet. Save Meta Unified Login Config ID (META_IG_CONFIG_ID) under Meta in Backoffice OAuth2 Providers, or configure legacy INSTAGRAM_APP_ID + INSTAGRAM_APP_SECRET.'
        };
      }
      const u = new URL('https://www.instagram.com/oauth/authorize');
      u.searchParams.set('enable_fb_login', '0');
      u.searchParams.set('force_authentication', '1');
      u.searchParams.set('client_id', ig.clientId);
      u.searchParams.set('redirect_uri', callbackUri);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set(
        'scope',
        'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_content_publish,instagram_business_manage_insights'
      );
      u.searchParams.set('state', state);
      authorizeUrl = u.toString();
    }
  } else if (network === 'instagram' || network === 'facebook' || network === 'metaAds') {
    const meta = resolveProviderCredentials('meta', env, globalMeta);
    if (!meta.clientId || !meta.clientSecret) {
      return {
        error:
          'Meta / Facebook OAuth2 is not activated yet. Add META_APP_ID + META_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const scopes =
      network === 'metaAds'
        ? 'ads_read,ads_management,pages_show_list'
        : 'pages_show_list,pages_manage_metadata,pages_read_engagement,read_insights,pages_manage_posts,instagram_basic,instagram_content_publish,instagram_manage_insights,instagram_manage_messages';
    const u = new URL(`https://www.facebook.com/${resolveMetaGraphVersion(env)}/dialog/oauth`);
    u.searchParams.set('client_id', meta.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', scopes);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('auth_type', 'rerequest');
    authorizeUrl = u.toString();
  } else if (network === 'threads') {
    const th = resolveProviderCredentials('threads', env, globalMeta);
    if (!th.clientId || !th.clientSecret) {
      return {
        error:
          'Threads OAuth2 is not activated yet. Add THREADS_APP_ID + THREADS_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://threads.net/oauth/authorize');
    u.searchParams.set('client_id', th.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('scope', 'threads_basic,threads_content_publish,threads_manage_insights');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'tiktokAds') {
    const ttAds = resolveTikTokAdsCredentials(env);
    if (!ttAds.configured) {
      return {
        error:
          'TikTok Ads (Marketing API) is not activated yet. Add TIKTOK_ADS_APP_ID + TIKTOK_ADS_APP_SECRET in Cloudflare secrets.'
      };
    }
    const u = new URL('https://business-api.tiktok.com/portal/auth');
    u.searchParams.set('app_id', ttAds.appId);
    u.searchParams.set('state', state);
    u.searchParams.set('redirect_uri', callbackUri);
    authorizeUrl = u.toString();
  } else if (network === 'tiktok') {
    const tt = resolveProviderCredentials('tiktok', env, globalMeta);
    if (!tt.clientId || !tt.clientSecret) {
      return {
        error:
          'TikTok OAuth2 app credentials are not configured yet. Add TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
    u.searchParams.set('client_key', tt.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set('scope', 'user.info.basic,user.info.stats,video.list,video.publish,video.upload');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('disable_auto_auth', '1');
    authorizeUrl = u.toString();
  } else if (network === 'youtube' || network === 'gmb' || network === 'googleAds') {
    const gg = resolveProviderCredentials('google', env, globalMeta);
    if (!gg.clientId || !gg.clientSecret) {
      return {
        error:
          'Google OAuth2 app credentials are not configured yet. Add GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    const scope =
      network === 'youtube'
        ? 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/yt-analytics.readonly'
        : network === 'gmb'
          ? 'https://www.googleapis.com/auth/business.manage https://www.googleapis.com/auth/userinfo.email'
          : 'https://www.googleapis.com/auth/adwords https://www.googleapis.com/auth/userinfo.email';
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', gg.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('scope', scope);
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'twitter') {
    const tw = resolveProviderCredentials('twitter', env, globalMeta);
    if (!tw.clientId || !tw.clientSecret) {
      return {
        error:
          'X (Twitter) OAuth2 app credentials are not configured yet. Add X_CLIENT_ID + X_CLIENT_SECRET in Backoffice OAuth Setup or Cloudflare secrets.'
      };
    }
    codeVerifier = randomToken('pkce', 24);
    const challenge = await sha256Base64Url(codeVerifier);
    const u = new URL('https://twitter.com/i/oauth2/authorize');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', tw.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('scope', 'tweet.read tweet.write users.read offline.access');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl = u.toString();
  } else if (network === 'linkedin') {
    const liComm = resolveLinkedInCommunityCredentials(env);
    const li = liComm.configured ? liComm : resolveProviderCredentials('linkedin', env, globalMeta);
    if (!li.clientId || !li.clientSecret) {
      return {
        error:
          'LinkedIn OAuth2 is not activated yet. Add LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET (or LINKEDIN_COMMUNITY_CLIENT_ID + LINKEDIN_COMMUNITY_CLIENT_SECRET for Organization analytics) in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', li.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('state', state);
    u.searchParams.set(
      'scope',
      liComm.configured
        ? 'openid profile email r_organization_social rw_organization_admin r_organization_followers w_organization_social'
        : 'openid profile email w_member_social'
    );
    authorizeUrl = u.toString();
  } else if (network === 'pinterest') {
    const pi = resolveProviderCredentials('pinterest', env, globalMeta);
    if (!pi.clientId || !pi.clientSecret) {
      return {
        error:
          'Pinterest OAuth2 is not activated yet. Add PINTEREST_APP_ID + PINTEREST_APP_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://www.pinterest.com/oauth/');
    u.searchParams.set('client_id', pi.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'user_accounts:read,boards:read,pins:read,pins:write');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else if (network === 'twitch') {
    const tv = resolveProviderCredentials('twitch', env, globalMeta);
    if (!tv.clientId || !tv.clientSecret) {
      return {
        error:
          'Twitch OAuth2 is not activated yet. Add TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET in Backoffice OAuth2 Providers or Cloudflare secrets.'
      };
    }
    const u = new URL('https://id.twitch.tv/oauth2/authorize');
    u.searchParams.set('client_id', tv.clientId);
    u.searchParams.set('redirect_uri', callbackUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', 'user:read:email moderator:read:followers');
    u.searchParams.set('state', state);
    authorizeUrl = u.toString();
  } else {
    return { error: `Direct OAuth2 redirect is not used for ${network}.` };
  }

  await repo.saveOAuthState({
    state,
    userId,
    blogId,
    network,
    codeVerifier,
    redirectOrigin: origin.replace(/\/+$/, ''),
    createdAt: new Date().toISOString()
  });

  return { authorizeUrl, state };
}

export async function exchangeOAuthCallback(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  network: NetworkKey;
  code: string;
  state: string;
  authenticatedUser: UserAccountRow;
}): Promise<{ redirectUrl: string; popup: boolean; accountHandle: string; blogId: number } | { error: string; popup: boolean }> {
  const isPopup = params.state.startsWith('oasp');
  const isIgUnified = params.state.startsWith('oaspigun_') || params.state.startsWith('oasigun_');
  const isIgDirect = params.state.startsWith('oaspig_') || params.state.startsWith('oasig_');
  const stateRow = await params.repo.consumeOAuthState(params.state);
  if (!stateRow || stateRow.network !== params.network) {
    return { error: 'Invalid or expired OAuth state.', popup: isPopup };
  }
  // SEC-19: Verify the signed-in browser user owns or has write access to the state's brand before
  // exchanging the provider code or storing any channel credentials.
  if (!params.authenticatedUser) {
    return {
      error: 'Active browser sign-in session required to finish connecting this channel.',
      popup: isPopup
    };
  }
  const access = await resolveBrandAccess(params.repo, params.authenticatedUser, stateRow.blogId, {
    requireAdmin: true
  });
  if (!access.ok || access.owner.userId !== stateRow.userId) {
    return {
      error: 'OAuth callback session does not match the brand workspace that initiated authorization.',
      popup: isPopup
    };
  }

  const globalMeta = await params.repo.getGlobalMeta();
  const callbackUri = `${stateRow.redirectOrigin}/api/v2/oauth/${params.network}/callback`;
  const env = params.env;
  let accessToken = '';
  let refreshToken: string | null = null;
  let expiresInSec: number | null = 3600;
  let accountId = '';
  let accountHandle = '';
  let initialFollowers: number | null = null;
  let googleAdsLoginCustomerId: string | null = null;
  let metaGrantorUserId: string | null = null;

  const resolveMetaGrantorId = async (userToken: string): Promise<string | null> => {
    try {
      const r = await fetchJsonWithTimeout<{ id?: string | number }>(
        metaGraphUrl(`me?fields=id&access_token=${encodeURIComponent(userToken)}`, env)
      );
      if (!r.ok) return null;
      const j = r.data;
      const id = j?.id !== undefined && j?.id !== null ? String(j.id).trim() : '';
      return id || null;
    } catch {
      return null;
    }
  };

  try {
    if (params.network === 'instagram' && isIgUnified) {
      const meta = resolveProviderCredentials('meta', env, globalMeta);
      const tokenUrl = new URL(metaGraphUrl('oauth/access_token', env));
      tokenUrl.searchParams.set('client_id', meta.clientId);
      tokenUrl.searchParams.set('client_secret', meta.clientSecret);
      tokenUrl.searchParams.set('redirect_uri', callbackUri);
      tokenUrl.searchParams.set('code', params.code);
      const tRes = await fetchWithTimeout(tokenUrl.toString());
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
        error?: { message?: string };
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error?.message || 'Meta Unified Login token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      // Business Integration System User Access Tokens (SUAT) do not expire when expires_in is omitted or 0.
      expiresInSec = typeof tJson.expires_in === 'number' && tJson.expires_in > 0 ? tJson.expires_in : null;
      metaGrantorUserId = await resolveMetaGrantorId(accessToken);

      const assigned = await discoverUnifiedInstagramAccount(accessToken, env);
      if (assigned) {
        accountId = assigned.id;
        accountHandle = assigned.username ? `@${assigned.username}` : assigned.name || assigned.id;
        initialFollowers = assigned.followersCount;
      } else {
        const meRes = await fetchWithTimeout(
          metaGraphUrl(
            `me/accounts?fields=id,name,access_token,instagram_business_account{id,username,followers_count}&access_token=${encodeURIComponent(accessToken)}`,
            env
          )
        );
        const meJson = meRes.ok
          ? ((await meRes.json().catch(() => ({}))) as {
              data?: Array<{
                id: string;
                name: string;
                access_token?: string;
                instagram_business_account?: { id: string; username?: string; followers_count?: number };
              }>;
            })
          : {};
        const match = meJson.data?.find((p) => p.instagram_business_account);
        if (!match?.instagram_business_account) {
          return {
            error:
              'No Instagram professional account was shared during Meta Unified Login. Select an Instagram Business or Creator account in the Meta prompt and retry.',
            popup: isPopup
          };
        }
        accountId = match.instagram_business_account.id;
        accountHandle = `@${match.instagram_business_account.username || match.name}`;
        initialFollowers = returnedNumber(match.instagram_business_account.followers_count) ?? null;
        if (match.access_token) accessToken = match.access_token;
      }
    } else if (params.network === 'instagram' && isIgDirect) {
      const ig = resolveProviderCredentials('instagram', env, globalMeta);
      const tRes = await fetchWithTimeout('https://api.instagram.com/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: ig.clientId,
          client_secret: ig.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code: params.code
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        user_id?: string | number;
        error_message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error_message || 'Instagram OAuth token exchange failed.', popup: isPopup };
      }
      let rawIgToken = tJson.access_token;
      expiresInSec = 3600;
      if (tJson.user_id) accountId = String(tJson.user_id);

      // Exchange short-lived Instagram Business Login token for 60-day long-lived token
      const llRes = await fetchWithTimeout(
        `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(ig.clientSecret)}&access_token=${encodeURIComponent(rawIgToken)}`
      );
      if (llRes.ok) {
        const llJson = (await llRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
        if (llJson.access_token) {
          rawIgToken = llJson.access_token;
          expiresInSec = llJson.expires_in || 5184000;
        }
      }

      const meRes = await fetchWithTimeout(
        `${getInstagramGraphBase(env)}/me?fields=id,user_id,username,followers_count&access_token=${encodeURIComponent(rawIgToken)}`
      );
      if (meRes.ok) {
        const mj = (await meRes.json()) as {
          id?: string;
          user_id?: string;
          username?: string;
          followers_count?: number;
        };
        if (mj.user_id || mj.id) accountId = String(mj.user_id || mj.id);
        if (mj.username) accountHandle = `@${mj.username}`;
        initialFollowers = returnedNumber(mj.followers_count) ?? null;
      }
      accessToken = `igdirect:${rawIgToken}`;
    } else if (
      params.network === 'instagram' ||
      params.network === 'facebook' ||
      params.network === 'metaAds'
    ) {
      const meta = resolveProviderCredentials('meta', env, globalMeta);
      const tokenUrl = new URL(metaGraphUrl('oauth/access_token', env));
      tokenUrl.searchParams.set('client_id', meta.clientId);
      tokenUrl.searchParams.set('client_secret', meta.clientSecret);
      tokenUrl.searchParams.set('redirect_uri', callbackUri);
      tokenUrl.searchParams.set('code', params.code);
      const tRes = await fetchWithTimeout(tokenUrl.toString());
      const tJson = (await tRes.json()) as { access_token?: string; expires_in?: number; error?: { message?: string } };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error?.message || 'Meta OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      expiresInSec = tJson.expires_in || 5184000;
      metaGrantorUserId = await resolveMetaGrantorId(accessToken);

      if (params.network === 'metaAds') {
        const adRes = await fetchWithTimeout(
          metaGraphUrl(
            `me/adaccounts?fields=id,name,account_id,currency&access_token=${encodeURIComponent(accessToken)}`,
            env
          )
        );
        if (adRes.ok) {
          const adJson = (await adRes.json()) as { data?: Array<{ id: string; name?: string; account_id?: string }> };
          const firstAd = adJson.data?.[0];
          if (firstAd) {
            accountId = firstAd.id;
            accountHandle = firstAd.name || firstAd.id;
          }
        }
      } else {
        const meRes = await fetchWithTimeout(
          metaGraphUrl(
            `me/accounts?fields=id,name,fan_count,access_token,instagram_business_account{id,username,followers_count}&access_token=${encodeURIComponent(accessToken)}`,
            env
          )
        );
        if (meRes.ok) {
          const meJson = (await meRes.json()) as {
            data?: Array<{
              id: string;
              name: string;
              fan_count?: number;
              access_token?: string;
              instagram_business_account?: { id: string; username?: string; followers_count?: number };
            }>;
          };
          const firstPage = meJson.data?.[0];
          const igPage = meJson.data?.find((p) => p.instagram_business_account);
          if (params.network === 'instagram' && igPage?.instagram_business_account) {
            accountId = igPage.instagram_business_account.id;
            accountHandle = `@${igPage.instagram_business_account.username || igPage.name}`;
            initialFollowers = returnedNumber(igPage.instagram_business_account.followers_count) ?? null;
            if (igPage.access_token) accessToken = igPage.access_token;
          } else if (params.network === 'instagram') {
            const assigned = await discoverUnifiedInstagramAccount(accessToken, env);
            if (assigned) {
              accountId = assigned.id;
              accountHandle = assigned.username ? `@${assigned.username}` : assigned.name || assigned.id;
              initialFollowers = assigned.followersCount;
            } else {
              // A Facebook Page is not an Instagram identity: its ID and fan count are never used
              // to seed the Instagram channel. Without a discovered Instagram professional account
              // the channel stays disconnected and its audience unknown.
              return { error: NO_INSTAGRAM_ACCOUNT_ERROR, popup: isPopup };
            }
          } else if (firstPage) {
            accountId = firstPage.id;
            accountHandle = firstPage.name;
            initialFollowers = returnedNumber(firstPage.fan_count) ?? null;
            if (firstPage.access_token) accessToken = firstPage.access_token;
          }
        } else if (params.network === 'instagram') {
          // Page discovery failed: only an Instagram account Meta itself assigns to this login counts.
          const assigned = await discoverUnifiedInstagramAccount(accessToken, env);
          if (!assigned) {
            return { error: INSTAGRAM_DISCOVERY_FAILED_ERROR, popup: isPopup };
          }
          accountId = assigned.id;
          accountHandle = assigned.username ? `@${assigned.username}` : assigned.name || assigned.id;
          initialFollowers = assigned.followersCount;
        }
      }
    } else if (params.network === 'tiktokAds') {
      const ttAds = resolveTikTokAdsCredentials(env);
      if (!ttAds.configured) {
        return {
          error: 'TikTok Ads (Marketing API) credentials are not configured.',
          popup: isPopup
        };
      }
      const tRes = await fetchWithTimeout('https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: ttAds.appId,
          secret: ttAds.secret,
          auth_code: params.code,
          grant_type: 'authorization_code'
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        code?: number;
        message?: string;
        data?: { access_token?: string; advertiser_ids?: string[] };
      };
      if (!tRes.ok || !tJson.data?.access_token) {
        return { error: tJson.message || 'TikTok Marketing API token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.data.access_token;
      expiresInSec = null;
      const firstAdvId = tJson.data.advertiser_ids?.[0];
      if (firstAdvId) {
        accountId = String(firstAdvId);
        accountHandle = `TikTok Ads ${firstAdvId}`;
        const infoRes = await fetchWithTimeout(
          `https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?advertiser_ids=${encodeURIComponent(JSON.stringify([String(firstAdvId)]))}`,
          { headers: { 'Access-Token': accessToken } }
        ).catch(() => null);
        if (infoRes?.ok) {
          const infoJson = (await infoRes.json().catch(() => ({}))) as {
            data?: { list?: Array<{ advertiser_id?: string; name?: string }> };
          };
          const adv = infoJson.data?.list?.[0];
          if (adv?.name) accountHandle = adv.name;
        }
      }
    } else if (params.network === 'tiktok') {
      const tt = resolveProviderCredentials('tiktok', env, globalMeta);
      const tRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_key: tt.clientId,
          client_secret: tt.clientSecret,
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json()) as { scope?: string; access_token?: string; refresh_token?: string; open_id?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'TikTok token exchange failed.', popup: isPopup };
      const granted = new Set(String(tJson.scope ?? '').split(/[\s,]+/));
      if (!granted.has('video.publish') || !granted.has('video.upload')) {
        return { error: 'Reconnect TikTok and grant video.publish and video.upload permissions.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 86400;
      accountId = tJson.open_id || accountId;

      const uRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,follower_count', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (uRes.ok) {
        const uJson = (await uRes.json()) as { data?: { user?: { display_name?: string; follower_count?: number } } };
        if (uJson.data?.user?.display_name) accountHandle = `@${uJson.data.user.display_name}`;
        initialFollowers = returnedNumber(uJson.data?.user?.follower_count) ?? null;
      }
    } else if (params.network === 'youtube' || params.network === 'gmb' || params.network === 'googleAds') {
      const gg = resolveProviderCredentials('google', env, globalMeta);
      const tRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: params.code,
          client_id: gg.clientId,
          client_secret: gg.clientSecret,
          redirect_uri: callbackUri,
          grant_type: 'authorization_code'
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        const googleErr = [tJson.error, tJson.error_description].filter(Boolean).join(': ');
        const msg =
          tJson.error === 'invalid_client'
            ? `Google OAuth client secret is invalid (${googleErr}). Update the Google Client Secret in Backoffice -> OAuth2 Providers.`
            : googleErr
              ? `Google OAuth token exchange failed (${googleErr}).`
              : 'Google OAuth token exchange failed.';
        return { error: msg, popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 3600;

      if (params.network === 'youtube') {
        const chRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (chRes.ok) {
          const chJson = (await chRes.json()) as {
            items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          };
          const ch = chJson.items?.[0];
          if (ch) {
            accountId = ch.id;
            accountHandle = ch.snippet?.customUrl || ch.snippet?.title || accountHandle;
            initialFollowers = returnedNumber(ch.statistics?.subscriberCount) ?? null;
          }
        }
      } else if (params.network === 'googleAds') {
        const devToken = resolveGoogleAdsDeveloperToken(env);
        const discovered = devToken
          ? await discoverGoogleAdsCustomer({
              accessToken,
              developerToken: devToken,
              preferredLoginCustomerId: resolveGoogleAdsLoginCustomerId(env),
              env
            })
          : null;
        if (discovered) {
          accountId = discovered.customerId;
          accountHandle = discovered.descriptiveName || `Google Ads ${discovered.customerId}`;
          googleAdsLoginCustomerId = discovered.loginCustomerId ?? null;
        } else {
          const uiRes = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` }
          });
          if (uiRes.ok) {
            const ui = (await uiRes.json()) as { sub?: string; email?: string; name?: string };
            if (ui.sub) accountId = ui.sub;
            if (ui.email || ui.name) accountHandle = ui.email || ui.name || accountHandle;
          }
        }
      } else if (params.network === 'gmb') {
        const discovered = await discoverGoogleBusinessLocation(accessToken);
        if (discovered) {
          accountId = discovered.locationName;
          accountHandle = discovered.title;
        } else {
          const uiRes = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${accessToken}` }
          });
          if (uiRes.ok) {
            const ui = (await uiRes.json()) as { sub?: string; email?: string; name?: string };
            if (ui.sub) accountId = ui.sub;
            if (ui.email || ui.name) accountHandle = ui.email || ui.name || accountHandle;
          }
        }
      } else {
        const uiRes = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (uiRes.ok) {
          const ui = (await uiRes.json()) as { sub?: string; email?: string; name?: string };
          if (ui.sub) accountId = ui.sub;
          if (ui.email || ui.name) accountHandle = ui.email || ui.name || accountHandle;
        }
      }
    } else if (params.network === 'twitter') {
      const tw = resolveProviderCredentials('twitter', env, globalMeta);
      const basic = btoa(`${tw.clientId}:${tw.clientSecret}`);
      const tRes = await fetchWithTimeout('https://api.twitter.com/2/oauth2/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code_verifier: stateRow.codeVerifier || ''
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'X OAuth2 token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 7200;

      const meRes = await fetchWithTimeout('https://api.twitter.com/2/users/me?user.fields=public_metrics', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
        };
        if (meJson.data) {
          accountId = meJson.data.id;
          accountHandle = `@${meJson.data.username}`;
          initialFollowers = returnedNumber(meJson.data.public_metrics?.followers_count) ?? null;
        }
      }
    } else if (params.network === 'linkedin') {
      const liComm = resolveLinkedInCommunityCredentials(env);
      const li = liComm.configured ? liComm : resolveProviderCredentials('linkedin', env, globalMeta);
      const tRes = await fetchWithTimeout('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: params.code,
          redirect_uri: callbackUri,
          client_id: li.clientId,
          client_secret: li.clientSecret
        })
      });
      const tJson = (await tRes.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!tRes.ok || !tJson.access_token) return { error: 'LinkedIn OAuth token exchange failed.', popup: isPopup };
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 5184000;

      const org = liComm.configured ? await discoverLinkedInOrganization(accessToken, env) : null;
      if (org) {
        accountId = org.orgUrn;
        accountHandle = org.name;
      } else {
        const uRes = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (uRes.ok) {
          const uJson = (await uRes.json()) as { sub?: string; name?: string };
          if (uJson.sub) accountId = uJson.sub;
          if (uJson.name) accountHandle = uJson.name;
        }
      }
    } else if (params.network === 'threads') {
      const th = resolveProviderCredentials('threads', env, globalMeta);
      const tRes = await fetchWithTimeout('https://graph.threads.net/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: th.clientId,
          client_secret: th.clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri,
          code: params.code
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as { access_token?: string; user_id?: string; error_message?: string };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.error_message || 'Threads OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      expiresInSec = 3600;
      if (tJson.user_id) accountId = String(tJson.user_id);

      // Exchange short-lived Threads token for 60-day long-lived token
      const llRes = await fetchWithTimeout(
        `https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(th.clientSecret)}&access_token=${encodeURIComponent(accessToken)}`
      );
      if (llRes.ok) {
        const llJson = (await llRes.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
        if (llJson.access_token) {
          accessToken = llJson.access_token;
          expiresInSec = llJson.expires_in || 5184000;
        }
      }

      const meRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(accessToken)}`
      );
      if (meRes.ok) {
        const meJson = (await meRes.json()) as { id?: string; username?: string };
        if (meJson.id) accountId = meJson.id;
        if (meJson.username) accountHandle = `@${meJson.username}`;
      }
    } else if (params.network === 'pinterest') {
      const pi = resolveProviderCredentials('pinterest', env, globalMeta);
      const basic = btoa(`${pi.clientId}:${pi.clientSecret}`);
      const tRes = await fetchWithTimeout('https://api.pinterest.com/v5/oauth/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: params.code,
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.message || 'Pinterest OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 2592000;

      const uRes = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (uRes.ok) {
        const uj = (await uRes.json()) as { username?: string; follower_count?: number };
        if (uj.username) {
          accountId = uj.username;
          accountHandle = `@${uj.username}`;
        }
        initialFollowers = returnedNumber(uj.follower_count) ?? null;
      }
    } else if (params.network === 'twitch') {
      const tv = resolveProviderCredentials('twitch', env, globalMeta);
      const tRes = await fetchWithTimeout('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: tv.clientId,
          client_secret: tv.clientSecret,
          code: params.code,
          grant_type: 'authorization_code',
          redirect_uri: callbackUri
        })
      });
      const tJson = (await tRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        message?: string;
      };
      if (!tRes.ok || !tJson.access_token) {
        return { error: tJson.message || 'Twitch OAuth token exchange failed.', popup: isPopup };
      }
      accessToken = tJson.access_token;
      refreshToken = tJson.refresh_token || null;
      expiresInSec = tJson.expires_in || 14400;

      const uRes = await fetchWithTimeout('https://api.twitch.tv/helix/users', {
        headers: {
          'Client-Id': tv.clientId,
          Authorization: `Bearer ${accessToken}`
        }
      });
      if (uRes.ok) {
        const uj = (await uRes.json()) as { data?: Array<{ id: string; login: string }> };
        if (uj.data?.[0]) {
          accountId = uj.data[0].id;
          accountHandle = `@${uj.data[0].login}`;
        }
      }
    }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'OAuth provider communication failed.',
      popup: isPopup
    };
  }

  if (!accountId.trim()) {
    return {
      error: `Could not verify the connected ${params.network} account identity. Reconnect and grant profile permissions.`,
      popup: isPopup
    };
  }
  if (!accountHandle.trim()) {
    accountHandle = accountId;
  }

  const nowIso = new Date().toISOString();
  const expiresAt =
    expiresInSec !== null && expiresInSec > 0 ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null;

  const connectAttemptId = randomToken('conn', 12);
  const savedCred: OAuthCredentialRow = {
    blogId: stateRow.blogId,
    userId: stateRow.userId,
    network: params.network,
    accessToken,
    refreshToken,
    expiresAt,
    accountId,
    accountHandle,
    updatedAt: nowIso
  };
  // Serialize per-channel callback commits and persist brand connection identity + encrypted OAuth
  // credential inside ONE atomic saveUser transaction so a superseded callback can never overwrite
  // a newer connection's credential and a credential-write failure never leaves a half-switched
  // brand connection (no lastSync-based rollback window).
  await withChannelConnectLock(`${stateRow.blogId}:${params.network}`, async () => {
    const activation = await runAtomicUserMutation(
      params.repo,
      stateRow.userId,
      async (user) => {
        const brand = user.workspace.brands.find((b) => b.blogId === stateRow.blogId);
        if (!brand || !brand.connections[params.network]) {
          return { save: false, value: false };
        }
        // Close the outgoing account's metric history BEFORE the connection identity is replaced:
        // beginMetricAccount reads the previous account from the connection, so running it after
        // the swap would stamp the old account's unattributed rows and baselines as the new one.
        beginMetricAccount(user.workspace, brand, params.network, accountId, accountHandle, nowIso);
        brand.connections[params.network].connected = true;
        brand.connections[params.network].verified = true;
        brand.connections[params.network].authMode = 'oauth';
        brand.connections[params.network].accountId = accountId;
        brand.connections[params.network].accountHandle = accountHandle;
        brand.connections[params.network].lastSync = nowIso;
        brand.connections[params.network].connectAttemptId = connectAttemptId;
        if (['facebook', 'instagram', 'threads', 'metaAds'].includes(params.network)) {
          // This is authoritative even when updating the legacy reverse index fails.
          brand.connections[params.network].metaGrantorHash =
            metaGrantorUserId ? await sha256Hex(metaGrantorUserId) : null;
        }
        if (params.network === 'googleAds') {
          brand.googleAdsLoginCustomerId = googleAdsLoginCustomerId;
        }
        return { save: true, value: true };
      },
      { saveOptions: { upsertOAuthCredential: savedCred } }
    );
    if (!activation?.value) return;

    if (
      params.network === 'facebook' ||
      params.network === 'instagram' ||
      params.network === 'threads' ||
      params.network === 'metaAds'
    ) {
      await params.repo
        .updateGlobalMeta((metaDoc) => {
          const prevGrantors = metaDoc.metaGrantorLinks ?? {};
          const nextGrantors: NonNullable<typeof metaDoc.metaGrantorLinks> = {};
          let changed = false;
          for (const [grantorId, links] of Object.entries(prevGrantors)) {
            const filtered = (links ?? []).filter(
              (item) => !(item.blogId === stateRow.blogId && item.network === params.network)
            );
            if (filtered.length !== (links ?? []).length) changed = true;
            if (filtered.length > 0) nextGrantors[grantorId] = filtered;
          }
          if (metaGrantorUserId) {
            const list = [...(nextGrantors[metaGrantorUserId] ?? [])];
            list.push({
              userId: stateRow.userId,
              blogId: stateRow.blogId,
              network: params.network,
              accountId,
              updatedAt: nowIso
            });
            nextGrantors[metaGrantorUserId] = list;
            changed = true;
          }
          if (!changed) return { save: false, value: false };
          metaDoc.metaGrantorLinks = nextGrantors;
          return { save: true, value: true };
        })
        .catch(() => undefined);
    }

    // Provider requests and inventory writes must not repeat on workspace conflicts.
    const scratch = structuredClone(activation.user.workspace);
    const scratchBrand = scratch.brands.find((b) => b.blogId === stateRow.blogId && !b.deleted);
    if (!scratchBrand) return;
    const originalConnections = activation.user.workspace.brands.find((b) => b.blogId === stateRow.blogId)?.connections;
    if (importsMetric(params.network, 'followers', accountId)) {
      recordInitialMetricSnapshot(scratch, scratchBrand, params.network, initialFollowers);
    }
    await syncSingleChannel({
      repo: params.repo, env, workspace: scratch, brand: scratchBrand,
      network: params.network, cred: savedCred
    });

    await runAtomicUserMutation(params.repo, stateRow.userId, async (user) => {
      const brand = user.workspace.brands.find((b) => b.blogId === stateRow.blogId);
      const conn = brand?.connections?.[params.network];
      if (!brand || !conn || !conn.connected) {
        return { save: false, value: null };
      }
      // A reconnect or deletion during the network calls supersedes these metrics.
      if (
        brand.deleted || conn.connectAttemptId !== connectAttemptId ||
        (conn.accountId || '').trim() !== (savedCred.accountId || '').trim()
      ) {
        return { save: false, value: null };
      }
      mergeSyncedBrandState(user.workspace, scratch, stateRow.blogId, [params.network],
        activation.user.workspace.adCampaigns, originalConnections);
      return { save: true, value: true };
    });
  });

  return {
    redirectUrl: `${stateRow.redirectOrigin}/brands/connections?blogId=${stateRow.blogId}&oauth=connected&network=${params.network}`,
    popup: isPopup,
    accountHandle,
    blogId: stateRow.blogId
  };
}

export async function verifyAndConnectRealChannel(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  workspace: BeeloftDatabase;
  brand: Brand;
  network: NetworkKey;
  handle?: string;
  accessToken?: string;
  accountId?: string;
}): Promise<{ ok: true; accountId: string; accountHandle: string; detail: string } | { ok: false; error: string }> {
  const { network, brand, workspace, repo, env, userId } = params;
  const rawToken = (params.accessToken || '').trim();
  const rawHandle = (params.handle || '').trim();
  const rawAccountId = (params.accountId || '').trim();

  const nowIso = new Date().toISOString();

  let verifiedAccountId = rawAccountId;
  let verifiedHandle = rawHandle;
  let storedToken = rawToken;
  let storedRefresh: string | null = null;
  let authMode: Brand['connections'][NetworkKey]['authMode'] = 'token';
  let initialFollowers: number | null = null;

  try {
    if (network === 'bluesky') {
      const actor = rawHandle.replace(/^@/, '').trim();
      if (!actor) {
        return { ok: false, error: 'Enter your real Bluesky handle (for example: yourname.bsky.social).' };
      }
      if (rawToken) {
        // Real AT Protocol session authentication using Bluesky App Password
        const sessRes = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.server.createSession', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: actor, password: rawToken })
        });
        const sessJson = (await sessRes.json().catch(() => ({}))) as {
          did?: string;
          handle?: string;
          accessJwt?: string;
          refreshJwt?: string;
          message?: string;
        };
        if (!sessRes.ok || !sessJson.accessJwt || !sessJson.did) {
          return {
            ok: false,
            error: sessJson.message || `Bluesky authentication rejected (HTTP ${sessRes.status}). Check your handle and App Password.`
          };
        }
        verifiedAccountId = sessJson.did;
        verifiedHandle = `@${sessJson.handle || actor}`;
        storedToken = sessJson.accessJwt;
        storedRefresh = sessJson.refreshJwt || null;
        authMode = 'app_password';
      } else {
        // Real public Bluesky profile verification (read-only live analytics)
        const profRes = await fetchWithTimeout(
          `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`
        );
        const profJson = (await profRes.json().catch(() => ({}))) as {
          did?: string;
          handle?: string;
          followersCount?: number;
          message?: string;
        };
        if (!profRes.ok || !profJson.did) {
          return {
            ok: false,
            error: profJson.message || `Bluesky account "${actor}" was not found on public.api.bsky.app.`
          };
        }
        verifiedAccountId = profJson.did;
        verifiedHandle = `@${profJson.handle || actor}`;
        storedToken = `public:${profJson.did}`;
        authMode = 'public_handle';
        initialFollowers = returnedNumber(profJson.followersCount) ?? null;
      }
    } else if (network === 'telegram') {
      if (!isValidTelegramBotToken(rawToken)) {
        return {
          ok: false,
          error: 'Enter a valid Telegram Bot Token from @BotFather (format: 123456789:ABCdef...).'
        };
      }
      const chatId = rawAccountId || rawHandle;
      if (!chatId || !/^(@[a-zA-Z0-9_]{4,64}|-?\d{5,20})$/.test(chatId)) {
        return {
          ok: false,
          error: 'Enter a valid Telegram channel username (@mychannel) or numeric chat ID (-100...).'
        };
      }
      const meRes = await fetchWithTimeout(
        `https://api.telegram.org/bot${encodeURIComponent(rawToken)}/getMe`
      );
      const meJson = (await meRes.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { username?: string; first_name?: string };
        description?: string;
      };
      if (!meRes.ok || !meJson.ok || !meJson.result) {
        return {
          ok: false,
          error: meJson.description || `Telegram Bot API rejected the token (HTTP ${meRes.status}).`
        };
      }
      const chatRes = await fetchWithTimeout(
        `https://api.telegram.org/bot${encodeURIComponent(rawToken)}/getChat?chat_id=${encodeURIComponent(chatId)}`
      );
      const chatJson = (await chatRes.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { id?: number; title?: string; username?: string };
        description?: string;
      };
      if (!chatRes.ok || !chatJson.ok || !chatJson.result) {
        return {
          ok: false,
          error:
            chatJson.description ||
            `Telegram bot @${meJson.result.username || 'bot'} cannot access chat "${chatId}". Add the bot as a channel admin first.`
        };
      }
      verifiedAccountId = String(chatJson.result.id ?? chatId);
      verifiedHandle = chatJson.result.username
        ? `@${chatJson.result.username}`
        : chatJson.result.title || chatId;
      storedToken = `tgbot:${rawToken}`;
      authMode = 'token';
    } else if (network === 'discord') {
      const parsedWh = parseDiscordWebhookUrl(rawToken);
      if (!parsedWh) {
        return {
          ok: false,
          error:
            'Enter an official HTTPS Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>).'
        };
      }
      const whRes = await fetchWithTimeout(parsedWh.cleanUrl);
      const whJson = (await whRes.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        channel_id?: string;
        message?: string;
      };
      if (!whRes.ok || !whJson.id) {
        return {
          ok: false,
          error: whJson.message || `Discord rejected the webhook URL (HTTP ${whRes.status}).`
        };
      }
      verifiedAccountId = whJson.id;
      verifiedHandle = rawHandle || whJson.name || `Discord #${whJson.channel_id || whJson.id}`;
      storedToken = `dcwh:${parsedWh.cleanUrl}`;
      authMode = 'token';
    } else if (network === 'youtube') {
      const apiKey = rawToken.startsWith('AIza') ? rawToken : (!rawToken && env?.YOUTUBE_API_KEY ? env.YOUTUBE_API_KEY : '');
      if (apiKey) {
        const cleanHandle = rawHandle.replace(/^@/, '').trim();
        const isChannelId = /^UC[\w-]{20,}$/.test(rawAccountId || cleanHandle);
        const query = isChannelId
          ? `id=${encodeURIComponent(rawAccountId || cleanHandle)}`
          : cleanHandle
            ? `forHandle=${encodeURIComponent(cleanHandle)}`
            : '';
        if (!query) {
          return { ok: false, error: 'Enter your real YouTube @handle or Channel ID (UC...) alongside your YouTube Data API v3 Key.' };
        }
        const chRes = await fetchWithTimeout(
          `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${query}&key=${encodeURIComponent(apiKey)}`
        );
        const chJson = (await chRes.json().catch(() => ({}))) as {
          items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          error?: { message?: string };
        };
        if (!chRes.ok) {
          return { ok: false, error: chJson.error?.message || `YouTube Data API rejected the key (HTTP ${chRes.status}).` };
        }
        const ch = chJson.items?.[0];
        if (!ch) {
          return { ok: false, error: `YouTube channel "${rawHandle || rawAccountId}" was not found.` };
        }
        verifiedAccountId = ch.id;
        verifiedHandle = ch.snippet?.customUrl || ch.snippet?.title || rawHandle;
        storedToken = rawToken.startsWith('AIza') ? `apikey:${apiKey}` : 'apikey:platform';
        authMode = 'api_key';
        initialFollowers = returnedNumber(ch.statistics?.subscriberCount) ?? null;
      } else if (rawToken) {
        const chRes = await fetchWithTimeout('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true', {
          headers: { Authorization: `Bearer ${rawToken}` }
        });
        const chJson = (await chRes.json().catch(() => ({}))) as {
          items?: Array<{ id: string; snippet?: { title?: string; customUrl?: string }; statistics?: { subscriberCount?: string } }>;
          error?: { message?: string };
        };
        if (!chRes.ok || !chJson.items?.[0]) {
          return {
            ok: false,
            error: chJson.error?.message || `Google OAuth token verification failed for YouTube (HTTP ${chRes.status}).`
          };
        }
        const ch = chJson.items[0];
        verifiedAccountId = ch.id;
        verifiedHandle = ch.snippet?.customUrl || ch.snippet?.title || rawHandle;
        storedToken = rawToken;
        authMode = 'token';
        initialFollowers = returnedNumber(ch.statistics?.subscriberCount) ?? null;
      } else {
        return {
          ok: false,
          error: 'Real YouTube connection requires Google OAuth2 sign-in OR a YouTube Data API v3 Key (AIza...) with your real @channel handle.'
        };
      }
    } else if (network === 'instagram') {
      if (!rawToken) {
        return {
          ok: false,
          error: 'Real Instagram connection requires Meta OAuth2 sign-in or a valid Meta Graph API Access Token.'
        };
      }
      if (rawAccountId) {
        const r = await fetchWithTimeout(
          metaGraphUrl(
            `${encodeURIComponent(rawAccountId)}?fields=id,username,followers_count&access_token=${encodeURIComponent(rawToken)}`,
            env
          )
        );
        const j = (await r.json().catch(() => ({}))) as { id?: string; username?: string; followers_count?: number; error?: { message?: string } };
        if (!r.ok || !j.id) {
          return { ok: false, error: j.error?.message || `Instagram Graph API rejected token/ID (HTTP ${r.status}).` };
        }
        verifiedAccountId = j.id;
        verifiedHandle = j.username ? `@${j.username}` : rawHandle || j.id;
        initialFollowers = returnedNumber(j.followers_count) ?? null;
      } else {
        const r = await fetchWithTimeout(
          metaGraphUrl(
            `me/accounts?fields=id,name,access_token,instagram_business_account{id,username,followers_count}&access_token=${encodeURIComponent(rawToken)}`,
            env
          )
        );
        const j = (await r.json().catch(() => ({}))) as {
          data?: Array<{
            id: string;
            name: string;
            access_token?: string;
            instagram_business_account?: { id: string; username?: string; followers_count?: number };
          }>;
          error?: { message?: string };
        };
        if (!r.ok) {
          const assigned = await discoverUnifiedInstagramAccount(rawToken, env);
          if (assigned) {
            verifiedAccountId = assigned.id;
            verifiedHandle = assigned.username ? `@${assigned.username}` : assigned.name || assigned.id;
            initialFollowers = assigned.followersCount;
          } else {
            return { ok: false, error: j.error?.message || `Meta Graph API rejected the access token (HTTP ${r.status}).` };
          }
        } else {
          const match = j.data?.find((p) => p.instagram_business_account);
          if (match?.instagram_business_account) {
            verifiedAccountId = match.instagram_business_account.id;
            verifiedHandle = `@${match.instagram_business_account.username || match.name}`;
            initialFollowers = returnedNumber(match.instagram_business_account.followers_count) ?? null;
            if (match.access_token) storedToken = match.access_token;
          } else {
            const assigned = await discoverUnifiedInstagramAccount(rawToken, env);
            if (!assigned) {
              return {
                ok: false,
                error:
                  'Token is valid, but no Instagram Business/Creator account was found via assigned Instagram accounts or linked Facebook Pages. Select it during Meta Unified Login or enter the IG User ID.'
              };
            }
            verifiedAccountId = assigned.id;
            verifiedHandle = assigned.username ? `@${assigned.username}` : assigned.name || assigned.id;
            initialFollowers = assigned.followersCount;
          }
        }
      }
    } else if (network === 'facebook') {
      if (!rawToken) {
        return { ok: false, error: 'Real Facebook Page connection requires Meta OAuth2 or a valid Page/User Access Token.' };
      }
      if (rawAccountId) {
        const r = await fetchWithTimeout(
          metaGraphUrl(
            `${encodeURIComponent(rawAccountId)}?fields=id,name,fan_count&access_token=${encodeURIComponent(rawToken)}`,
            env
          )
        );
        const j = (await r.json().catch(() => ({}))) as { id?: string; name?: string; fan_count?: number; error?: { message?: string } };
        if (!r.ok || !j.id) {
          return { ok: false, error: j.error?.message || `Facebook Graph API rejected token/Page ID (HTTP ${r.status}).` };
        }
        verifiedAccountId = j.id;
        verifiedHandle = j.name || rawHandle || j.id;
        initialFollowers = returnedNumber(j.fan_count) ?? null;
      } else {
        const r = await fetchWithTimeout(
          metaGraphUrl(
            `me/accounts?fields=id,name,fan_count,access_token&access_token=${encodeURIComponent(rawToken)}`,
            env
          )
        );
        const j = (await r.json().catch(() => ({}))) as {
          data?: Array<{ id: string; name: string; fan_count?: number; access_token?: string }>;
          error?: { message?: string };
        };
        if (!r.ok) {
          return { ok: false, error: j.error?.message || `Facebook Graph API rejected the access token (HTTP ${r.status}).` };
        }
        const firstPage = j.data?.[0];
        if (!firstPage) {
          return { ok: false, error: 'No Facebook Pages found on this token. Grant pages_show_list or pass your Page ID.' };
        }
        verifiedAccountId = firstPage.id;
        verifiedHandle = firstPage.name;
        initialFollowers = returnedNumber(firstPage.fan_count) ?? null;
        if (firstPage.access_token) storedToken = firstPage.access_token;
      }
    } else if (network === 'metaAds') {
      if (!rawToken) {
        return { ok: false, error: 'Real Meta Ads connection requires Meta OAuth2 or a Meta Marketing API Access Token (ads_read).' };
      }
      const url = rawAccountId
        ? metaGraphUrl(
            `${encodeURIComponent(rawAccountId.startsWith('act_') ? rawAccountId : `act_${rawAccountId}`)}?fields=id,name,account_id,currency&access_token=${encodeURIComponent(rawToken)}`,
            env
          )
        : metaGraphUrl(
            `me/adaccounts?fields=id,name,account_id,currency&access_token=${encodeURIComponent(rawToken)}`,
            env
          );
      const r = await fetchWithTimeout(url);
      const j = (await r.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        data?: Array<{ id: string; name?: string }>;
        error?: { message?: string };
      };
      if (!r.ok) {
        return { ok: false, error: j.error?.message || `Meta Marketing API rejected the access token (HTTP ${r.status}).` };
      }
      const adAcc = j.id ? { id: j.id, name: j.name } : j.data?.[0];
      if (!adAcc?.id) {
        return { ok: false, error: 'No Meta Ad Accounts found on this token.' };
      }
      verifiedAccountId = adAcc.id;
      verifiedHandle = adAcc.name || adAcc.id;
    } else if (network === 'threads') {
      if (!rawToken) {
        return { ok: false, error: 'Real Threads connection requires Meta OAuth2 or a Threads API Access Token.' };
      }
      const r = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(rawToken)}`
      );
      const j = (await r.json().catch(() => ({}))) as { id?: string; username?: string; error?: { message?: string } };
      if (!r.ok || !j.id) {
        return { ok: false, error: j.error?.message || `Threads API rejected the token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.id;
      verifiedHandle = j.username ? `@${j.username}` : rawHandle || j.id;
    } else if (network === 'tiktok' || network === 'tiktokAds') {
      if (!rawToken) {
        return { ok: false, error: 'Real TikTok connection requires TikTok OAuth2 or a valid TikTok API Access Token.' };
      }
      const r = await fetchWithTimeout('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,follower_count', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as {
        data?: { user?: { open_id?: string; display_name?: string; follower_count?: number } };
        error?: { message?: string };
      };
      if (!r.ok || !j.data?.user?.open_id) {
        return { ok: false, error: j.error?.message || `TikTok API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.data.user.open_id;
      verifiedHandle = j.data.user.display_name ? `@${j.data.user.display_name}` : rawHandle || verifiedAccountId;
      initialFollowers = returnedNumber(j.data.user.follower_count) ?? null;
    } else if (network === 'twitter') {
      if (!rawToken) {
        return { ok: false, error: 'Real X (Twitter) connection requires X OAuth2 or a valid X API v2 Bearer/User Token.' };
      }
      const meRes = await fetchWithTimeout('https://api.twitter.com/2/users/me?user.fields=public_metrics', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      if (meRes.ok) {
        const j = (await meRes.json()) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
        };
        if (j.data) {
          verifiedAccountId = j.data.id;
          verifiedHandle = `@${j.data.username}`;
          initialFollowers = returnedNumber(j.data.public_metrics?.followers_count) ?? null;
        }
      } else {
        const cleanUser = rawHandle.replace(/^@/, '').trim();
        if (!cleanUser) {
          return { ok: false, error: `X API rejected token (HTTP ${meRes.status}). Provide your @username when using an App Bearer Token.` };
        }
        const byRes = await fetchWithTimeout(
          `https://api.twitter.com/2/users/by/username/${encodeURIComponent(cleanUser)}?user.fields=public_metrics`,
          { headers: { Authorization: `Bearer ${rawToken}` } }
        );
        const bj = (await byRes.json().catch(() => ({}))) as {
          data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
          detail?: string;
        };
        if (!byRes.ok || !bj.data) {
          return { ok: false, error: bj.detail || `X API could not verify @${cleanUser} (HTTP ${byRes.status}).` };
        }
        verifiedAccountId = bj.data.id;
        verifiedHandle = `@${bj.data.username}`;
        initialFollowers = returnedNumber(bj.data.public_metrics?.followers_count) ?? null;
      }
    } else if (network === 'linkedin') {
      if (!rawToken) {
        return { ok: false, error: 'Real LinkedIn connection requires LinkedIn OAuth2 or a valid LinkedIn Access Token.' };
      }
      const r = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as { sub?: string; name?: string; message?: string };
      if (!r.ok || !j.sub) {
        return { ok: false, error: j.message || `LinkedIn API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = rawAccountId || j.sub;
      verifiedHandle = j.name || rawHandle || j.sub;
    } else if (network === 'pinterest') {
      if (!rawToken) {
        return { ok: false, error: 'Real Pinterest connection requires a Pinterest v5 Access Token.' };
      }
      const r = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${rawToken}` }
      });
      const j = (await r.json().catch(() => ({}))) as { username?: string; follower_count?: number; message?: string };
      if (!r.ok || !j.username) {
        return { ok: false, error: j.message || `Pinterest API rejected the access token (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.username;
      verifiedHandle = `@${j.username}`;
      initialFollowers = returnedNumber(j.follower_count) ?? null;
    } else if (network === 'twitch') {
      if (!rawToken || !rawToken.includes(':')) {
        return { ok: false, error: 'Real Twitch connection requires credentials formatted as clientId:accessToken.' };
      }
      const [clientId, accessToken] = rawToken.split(':', 2);
      const r = await fetchWithTimeout('https://api.twitch.tv/helix/users', {
        headers: {
          'Client-Id': clientId.trim(),
          Authorization: `Bearer ${accessToken.trim()}`
        }
      });
      const j = (await r.json().catch(() => ({}))) as {
        data?: Array<{ id: string; login: string; display_name: string }>;
        message?: string;
      };
      if (!r.ok || !j.data?.[0]) {
        return { ok: false, error: j.message || `Twitch Helix API rejected credentials (HTTP ${r.status}).` };
      }
      verifiedAccountId = j.data[0].id;
      verifiedHandle = `@${j.data[0].login}`;
    } else if (network === 'gmb' || network === 'googleAds') {
      if (!rawToken) {
        return { ok: false, error: `Real ${network} connection requires Google OAuth2 or a valid Google Access Token.` };
      }
      if (network === 'googleAds') {
        const explicitCid = normalizeGoogleAdsCustomerId(rawAccountId);
        const devToken = resolveGoogleAdsDeveloperToken(env);
        const discovered =
          !explicitCid && devToken
            ? await discoverGoogleAdsCustomer({
                accessToken: rawToken,
                developerToken: devToken,
                preferredLoginCustomerId: resolveGoogleAdsLoginCustomerId(env),
                env
              })
            : null;
        if (discovered) {
          verifiedAccountId = discovered.customerId;
          verifiedHandle = rawHandle || discovered.descriptiveName || `Google Ads ${discovered.customerId}`;
          brand.googleAdsLoginCustomerId = discovered.loginCustomerId ?? null;
        } else {
          const r = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${rawToken}` }
          });
          const j = (await r.json().catch(() => ({}))) as { sub?: string; email?: string; name?: string };
          if (!r.ok || !j.sub) {
            return { ok: false, error: `Google rejected the access token for ${network} (HTTP ${r.status}).` };
          }
          verifiedAccountId = explicitCid || rawAccountId || j.sub;
          verifiedHandle = rawHandle || j.email || j.name || j.sub;
        }
      } else {
        const r = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${rawToken}` }
        });
        const j = (await r.json().catch(() => ({}))) as { sub?: string; email?: string; name?: string };
        if (!r.ok || !j.sub) {
          return { ok: false, error: `Google rejected the access token for ${network} (HTTP ${r.status}).` };
        }
        verifiedAccountId = rawAccountId || j.sub;
        verifiedHandle = j.email || j.name || rawHandle || j.sub;
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Unable to verify ${network} account against upstream API.`
    };
  }

  const cred: OAuthCredentialRow = {
    blogId: brand.blogId,
    userId,
    network,
    accessToken: storedToken,
    refreshToken: storedRefresh,
    expiresAt: network === 'bluesky' ? blueskyExpiry(storedToken) : null,
    accountId: verifiedAccountId,
    accountHandle: verifiedHandle,
    updatedAt: nowIso
  };
  await repo.saveOAuthCredential(cred);

  const connections = ensureBrandConnectionMap(brand);
  const conn = connections[network];
  beginMetricAccount(workspace, brand, network, verifiedAccountId, verifiedHandle, nowIso);
  conn.connected = true;
  conn.verified = true;
  conn.authMode = authMode;
  conn.accountId = verifiedAccountId;
  conn.accountHandle = verifiedHandle;
  conn.lastSync = nowIso;

  if (network === 'telegram' || network === 'discord') {
    return {
      ok: true,
      accountId: verifiedAccountId,
      accountHandle: verifiedHandle,
      detail: `Verified ${network === 'telegram' ? 'Telegram bot' : 'Discord webhook'} (${verifiedHandle})`
    };
  }

  if (importsMetric(network, 'followers', verifiedAccountId)) {
    recordInitialMetricSnapshot(workspace, brand, network, initialFollowers);
  }
  const syncDetail = await syncSingleChannel({
    repo,
    env,
    workspace,
    brand,
    network,
    cred
  });

  return {
    ok: true,
    accountId: verifiedAccountId,
    accountHandle: verifiedHandle,
    detail: syncDetail || `Verified ${verifiedHandle}`
  };
}
