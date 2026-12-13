import { randomToken } from '../security/crypto.js';
import type { PlatformRepository, RealtimeOverview, WebEventRow } from '../types.js';

const FALLBACK_COUNTRIES: Record<string, string> = {
  ID: 'Indonesia',
  US: 'United States',
  SG: 'Singapore',
  MY: 'Malaysia',
  AU: 'Australia',
  GB: 'United Kingdom',
  DE: 'Germany',
  NL: 'Netherlands',
  JP: 'Japan',
  IN: 'India',
  ES: 'Spain',
  FR: 'France',
  CA: 'Canada',
  BR: 'Brazil',
  KR: 'South Korea',
  TH: 'Thailand',
  VN: 'Vietnam',
  PH: 'Philippines'
};

export function resolveCountryName(code?: string | null): { code: string; name: string } {
  const clean = (code || '').trim().toUpperCase();
  if (!clean || clean === 'XX' || clean === 'T1') {
    return { code: 'UN', name: 'Unknown' };
  }
  if (FALLBACK_COUNTRIES[clean]) {
    return { code: clean, name: FALLBACK_COUNTRIES[clean] };
  }
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const dn = new Intl.DisplayNames(['en'], { type: 'region' });
      const resolved = dn.of(clean);
      if (resolved) return { code: clean, name: resolved };
    }
  } catch {
    // Fallback to code string
  }
  return { code: clean, name: clean };
}

const SENSITIVE_TELEMETRY_PREFIXES = [
  '/new-password',
  '/activate-user',
  '/activate-collaborator',
  '/verify-email',
  '/oauth',
  '/api/v2/oauth',
  '/api/v2/auth'
];

export interface ExposedAuthToken {
  kind: 'verification' | 'reset' | 'invite';
  token: string;
}

export function extractExposedAuthTokensFromUrl(raw: unknown): ExposedAuthToken[] {
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.includes('?')) return [];
  try {
    const parsed = /^https?:\/\//i.test(trimmed)
      ? new URL(trimmed)
      : new URL(trimmed.startsWith('/') ? `https://local.invalid${trimmed}` : `https://local.invalid/${trimmed}`);
    const pathname = parsed.pathname.toLowerCase();
    const token = parsed.searchParams.get('token')?.trim();
    if (!token) return [];
    if (pathname.startsWith('/activate-user') || pathname.startsWith('/verify-email')) {
      return [{ kind: 'verification', token }];
    }
    if (pathname.startsWith('/new-password')) {
      return [{ kind: 'reset', token }];
    }
    if (pathname.startsWith('/activate-collaborator')) {
      return [{ kind: 'invite', token }];
    }
    return [];
  } catch {
    return [];
  }
}

export function sanitizeTelemetryPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed) return '/';

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => parsed.pathname.toLowerCase().startsWith(prefix))) {
        return '/auth/redacted';
      }
      return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
    } catch {
      pathname = trimmed;
    }
  }

  const stripped = (pathname.split('#')[0] || '/').split('?')[0] || '/';
  const normalized = stripped.startsWith('/') ? stripped : `/${stripped}`;
  const lower = normalized.toLowerCase();
  if (SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return '/auth/redacted';
  }
  return normalized.slice(0, 240);
}

export function sanitizeTelemetryReferrer(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto !== 'http:' && proto !== 'https:') return null;
    if (SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => parsed.pathname.toLowerCase().startsWith(prefix))) {
      return parsed.origin.slice(0, 240);
    }
    return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
  } catch {
    const cleaned = (trimmed.split('#')[0] || '').split('?')[0]?.trim() || '';
    if (!cleaned || /(?:token|code|state|password)=/i.test(cleaned)) return null;
    return cleaned.slice(0, 240);
  }
}

const TRACKING_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

function cleanTrackingId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 64);
  return TRACKING_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * The stable visitor component of the first-party `_bm` cookie (`BM1$t<issued>$u<uid>$p1$v<visitor>$l<last>`).
 * The cookie as a whole changes every time it is reissued, so it must never be used as a visitor id.
 */
export function visitorIdFromBmCookie(rawCookie: unknown): string | null {
  if (typeof rawCookie !== 'string' || !rawCookie) return null;
  let value = rawCookie;
  try {
    value = decodeURIComponent(rawCookie);
  } catch {
    value = rawCookie;
  }
  if (!value.startsWith('BM1$')) return null;
  for (const part of value.split('$').slice(1)) {
    if (part.startsWith('v')) return cleanTrackingId(part.slice(1));
  }
  return null;
}

/** Campaign tag as sent by a public page: printable, single line, bounded. Empty = not tagged. */
export function sanitizeUtmValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80).trim();
  return cleaned || null;
}

export interface PublicPageTracking {
  visitorId: string;
  sessionId: string;
  utmSource: string | null;
  utmMedium: string | null;
  referrer: string | null;
}

/**
 * One visitor and session identity plus landing attribution for the public SmartLink requests.
 * Identity: the `_bm` cookie's visitor component, else the id the page already holds, else a new
 * one that is returned to the page so its click reuses it. The referring page is the navigation
 * referrer reported by the page; the API request's own Referer header is the bio page itself.
 */
export function resolvePublicPageTracking(params: {
  bmCookie: unknown;
  input: Record<string, unknown>;
  pagePath: string;
}): PublicPageTracking {
  const { input } = params;
  const visitorId =
    visitorIdFromBmCookie(params.bmCookie) || cleanTrackingId(input.visitorId) || randomToken('vis', 6);
  const sessionId = cleanTrackingId(input.sessionId) || randomToken('ses', 6);
  let referrer = sanitizeTelemetryReferrer(input.ref ?? input.referrer);
  if (referrer) {
    try {
      // A referrer that is this bio page is a reload or an in-page request, not a traffic source.
      if (new URL(referrer).pathname.replace(/\/+$/, '') === params.pagePath.replace(/\/+$/, '')) referrer = null;
    } catch {
      // Keep non-URL referrers as sanitized above.
    }
  }
  return {
    visitorId,
    sessionId,
    utmSource: sanitizeUtmValue(input.utm_source ?? input.utmSource),
    utmMedium: sanitizeUtmValue(input.utm_medium ?? input.utmMedium),
    referrer
  };
}

export function buildEmbedTrackerScript(origin: string): string {
  const endpoint = `${origin.replace(/\/+$/, '')}/s/collect`;
  return `(function(){
  try {
    var s = document.currentScript || document.querySelector('script[data-key]');
    var key = s && s.getAttribute('data-key');
    if (!key) return;
    // One tracker per tracking key per page: a second copy of the same embed must not send the
    // page load again or install a second click handler (#141).
    var started = window.__bmTrackerKeys || (window.__bmTrackerKeys = {});
    if (started[key]) return;
    started[key] = true;
    var endpoint = ${JSON.stringify(endpoint)};
    function rid(n) {
      var out = '';
      while (out.length < n) out += Math.random().toString(36).slice(2);
      return out.slice(0, n);
    }
    // Identity generated for this page first; storage only makes it last longer. A browser that
    // rejects storage keeps its own generated identity instead of a sentinel shared by everyone.
    var vid = 'vis_' + rid(10) + Date.now().toString(36);
    var sid = 'ses_' + rid(10);
    try {
      var storedVid = localStorage.getItem('_bm_vid');
      if (storedVid) vid = storedVid;
      else localStorage.setItem('_bm_vid', vid);
    } catch (_) {}
    try {
      var storedSid = sessionStorage.getItem('_bm_sid');
      if (storedSid) sid = storedSid;
      else sessionStorage.setItem('_bm_sid', sid);
    } catch (_) {}
    var automated = false;
    try { automated = navigator.webdriver === true; } catch (_) {}
    function send(eventType, eventName, target) {
      var q = new URLSearchParams(location.search);
      var ref = null;
      if (document.referrer) {
        try { var ru = new URL(document.referrer); ref = ru.origin + ru.pathname; } catch (_) {}
      }
      // Generated once per logical event: the collector stores an event id at most once per brand.
      var eventId = 'ev_' + rid(16) + Date.now().toString(36);
      var payload = JSON.stringify({
        trackingKey: key,
        eventId: eventId,
        automated: automated,
        visitorId: vid,
        sessionId: sid,
        eventType: eventType,
        eventName: eventName,
        path: location.pathname,
        target: target || null,
        utmSource: q.get('utm_source'),
        utmMedium: q.get('utm_medium'),
        utmContent: q.get('utm_content'),
        referrer: ref
      });
      // Always deliver through fetch with credentials omitted. navigator.sendBeacon with a JSON Blob is a
      // credentialed CORS request, which Chrome rejects against the public collector's wildcard
      // Access-Control-Allow-Origin preflight, silently dropping every cross-origin pageview (#114).
      deliver(payload, 1);
    }
    // Bounded retry: at most 3 attempts per event, only for a rate-limited (429), failed (5xx) or
    // unsent request. Every attempt carries the same event id, so a retry can never double count.
    function deliver(payload, attempt) {
      function again(waitSeconds) {
        if (attempt >= 3) return;
        var wait = waitSeconds > 0 ? Math.min(waitSeconds, 60) : attempt * 2;
        setTimeout(function(){ deliver(payload, attempt + 1); }, wait * 1000 + Math.floor(Math.random() * 500));
      }
      try {
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
          mode: 'cors',
          credentials: 'omit'
        }).then(function(res) {
          if (!res || (res.status !== 429 && !(res.status >= 500))) return;
          var after = 0;
          try { after = parseInt(res.headers.get('Retry-After') || '0', 10) || 0; } catch (_) {}
          again(after);
        }).catch(function(){ again(0); });
      } catch (_) { again(0); }
    }
    send('pageview', 'page_view');
    var origPush = history.pushState;
    if (origPush) {
      history.pushState = function() {
        origPush.apply(this, arguments);
        setTimeout(function(){ send('pageview', 'spa_route_view'); }, 0);
      };
      window.addEventListener('popstate', function(){ send('pageview', 'spa_route_view'); });
    }
    document.addEventListener('click', function(e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a && a.href && a.hostname && a.hostname !== location.hostname) {
        // Typed action: a click is recorded as a click, not recognised by its name (#151).
        send('click', 'outbound_click', a.href);
      }
    }, true);
    // track(name) records a custom event (an interaction). A site that wants one of its own events
    // counted as a click says so explicitly: track(name, { click: true }) or trackClick(name).
    window.BeeloftTracker = {
      track: function(name, opts) { send(opts && opts.click === true ? 'click' : 'event', name || 'custom_event'); },
      trackClick: function(name) { send('click', name || 'custom_click'); }
    };
  } catch (_) {}
})();`;
}

export async function recordBrandWebEvent(params: {
  repo: PlatformRepository;
  /** Deterministic row id of a re-deliverable event; stored at most once. Random when omitted. */
  id?: string | null;
  blogId: number;
  visitorId: string;
  sessionId: string;
  eventType: WebEventRow['eventType'];
  eventName: string;
  path: string;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmContent?: unknown;
  referrer?: string | null;
  countryCode?: string | null;
}): Promise<WebEventRow & { duplicate: boolean }> {
  const nowIso = new Date().toISOString();
  const country = resolveCountryName(params.countryCode);

  const row: WebEventRow = {
    id: params.id || randomToken('wev', 8),
    blogId: params.blogId,
    visitorId: params.visitorId,
    sessionId: params.sessionId,
    eventType: params.eventType,
    path: sanitizeTelemetryPath(params.path),
    eventName: params.eventName || 'page_view',
    utmSource: params.utmSource || null,
    utmMedium: params.utmMedium || null,
    ...(typeof params.utmContent==='string' && /^[a-zA-Z0-9._:\/-]{1,256}$/.test(params.utmContent) ? {utmContent:params.utmContent} : {}),
    referrer: sanitizeTelemetryReferrer(params.referrer),
    countryCode: country.code,
    countryName: country.name,
    createdAt: nowIso
  };

  if (params.id) {
    const inserted = await params.repo.insertWebEventOnce(row);
    return { ...row, duplicate: !inserted };
  }
  await params.repo.insertWebEvent(row);
  return { ...row, duplicate: false };
}

/** "Active right now" counts visitors of the last five minutes. */
export const REALTIME_ACTIVE_WINDOW_MINUTES = 5;
/** Pageviews, the page / referrer / country lists and the country count cover the last 30 minutes. */
export const REALTIME_LIST_WINDOW_MINUTES = 30;

export async function computeRealtimeAnalytics(
  repo: PlatformRepository,
  blogId: number,
  webConnected: boolean
): Promise<RealtimeOverview> {
  if (!webConnected) {
    return {
      connected: false,
      isSample: false,
      activeVisitors: 0,
      pageViewsLast30m: 0,
      topActivePages: [],
      topReferrers: [],
      countries: [],
      activeCountries: 0,
      activeWindowMinutes: REALTIME_ACTIVE_WINDOW_MINUTES,
      listWindowMinutes: REALTIME_LIST_WINDOW_MINUTES
    };
  }

  const nowMs = Date.now();
  const since30mIso = new Date(nowMs - REALTIME_LIST_WINDOW_MINUTES * 60 * 1000).toISOString();
  const since5mIso = new Date(nowMs - REALTIME_ACTIVE_WINDOW_MINUTES * 60 * 1000).toISOString();

  const aggregated = await repo.aggregateRealtimeWebEvents(blogId, since30mIso, since5mIso);

  return {
    connected: true,
    isSample: false,
    activeVisitors: aggregated.activeVisitors,
    pageViewsLast30m: aggregated.pageViewsLast30m,
    topActivePages: aggregated.topActivePages,
    topReferrers: aggregated.topReferrers,
    countries: aggregated.countries,
    activeCountries: aggregated.activeCountries,
    activeWindowMinutes: REALTIME_ACTIVE_WINDOW_MINUTES,
    listWindowMinutes: REALTIME_LIST_WINDOW_MINUTES
  };
}
