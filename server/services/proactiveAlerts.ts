import { fieldMeasured, importsMetric } from './metricCoverage.js';
import { chooseUnit, peerEvidence, score } from './postEvidence.js';
import {
  fetchWithTimeout,
  sanitizePublicHttpsUrl,
  verifyPublicHttpsUrlDns
} from '../security/authGuard.js';
import type {
  BeeloftDatabase,
  Brand,
  BrandAlertConfig,
  EdgeEnv,
  EvolutionPostRow,
  NetworkKey,
  OAuthCredentialRow
} from '../types.js';
import { inferContentKind } from './contentInsights.js';
import { sendTransactionalEmail } from './mailer.js';
import { connectedAccountKey, rowAccountKey } from './metricAccounts.js';
import { selectPostsPublishedInWindow } from './postInventory.js';
import { presentPostRows } from './postMetrics.js';
import { META_REPORTING_TIME_ZONE, localDateOf, shiftIsoDate } from './reportingDay.js';

const ORGANIC_SOCIAL_NETWORKS: NetworkKey[] = [
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'pinterest',
  'threads',
  'bluesky',
  'twitch'
];

const MAX_LEDGER_ENTRIES = 100;
const VIRAL_LOOKBACK_HOURS = 72;
const VIRAL_MIN_BASELINE_POSTS = 3;
const VIRAL_MIN_MEDIAN = 50;
const REACH_DROP_MIN_BASELINE_AVG = 100;
const TOKEN_EXPIRY_WARNING_MS = 72 * 3600 * 1000;

export interface GeneratedAlert {
  dedupeKey: string;
  category: 'viral' | 'reach_drop' | 'sync_health' | 'posting_gap' | 'test';
  network?: NetworkKey;
  title: string;
  body: string;
}

export interface ExternalAlertDeliveryResult {
  emailSent: boolean;
  emailError?: string;
  webhookStatus: number | null;
  webhookError?: string;
}

export function defaultBrandAlertConfig(): BrandAlertConfig {
  return {
    enabled: true,
    viralBreakout: true,
    viralMultiplier: 2.5,
    reachDrop: true,
    syncHealth: true,
    postingGapDays: 7,
    emailEnabled: false,
    webhookUrl: null
  };
}

export function resolveBrandAlertConfig(brand: Brand | undefined): BrandAlertConfig {
  const base = defaultBrandAlertConfig();
  const cfg = brand?.alertConfig;
  if (!cfg) return base;
  return {
    enabled: typeof cfg.enabled === 'boolean' ? cfg.enabled : base.enabled,
    viralBreakout: typeof cfg.viralBreakout === 'boolean' ? cfg.viralBreakout : base.viralBreakout,
    viralMultiplier:
      typeof cfg.viralMultiplier === 'number' && Number.isFinite(cfg.viralMultiplier)
        ? Math.max(1.5, Math.min(10, Number(cfg.viralMultiplier.toFixed(1))))
        : base.viralMultiplier,
    reachDrop: typeof cfg.reachDrop === 'boolean' ? cfg.reachDrop : base.reachDrop,
    syncHealth: typeof cfg.syncHealth === 'boolean' ? cfg.syncHealth : base.syncHealth,
    postingGapDays:
      cfg.postingGapDays === null
        ? null
        : typeof cfg.postingGapDays === 'number' && Number.isInteger(cfg.postingGapDays) && cfg.postingGapDays >= 3 && cfg.postingGapDays <= 30
          ? cfg.postingGapDays
          : base.postingGapDays,
    emailEnabled: typeof cfg.emailEnabled === 'boolean' ? cfg.emailEnabled : base.emailEnabled,
    webhookUrl: typeof cfg.webhookUrl === 'string' && cfg.webhookUrl.trim() ? cfg.webhookUrl.trim() : null,
    ...(cfg.updatedAt ? { updatedAt: cfg.updatedAt } : {})
  };
}

export function validateBrandAlertConfigInput(
  body: Record<string, unknown>
): { ok: true; config: BrandAlertConfig } | { ok: false; error: string } {
  const base = defaultBrandAlertConfig();
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : base.enabled;
  const viralBreakout = typeof body.viralBreakout === 'boolean' ? body.viralBreakout : base.viralBreakout;
  const reachDrop = typeof body.reachDrop === 'boolean' ? body.reachDrop : base.reachDrop;
  const syncHealth = typeof body.syncHealth === 'boolean' ? body.syncHealth : base.syncHealth;
  const emailEnabled = typeof body.emailEnabled === 'boolean' ? body.emailEnabled : base.emailEnabled;

  let viralMultiplier = base.viralMultiplier;
  if (body.viralMultiplier !== undefined && body.viralMultiplier !== null && body.viralMultiplier !== '') {
    const m = Number(body.viralMultiplier);
    if (!Number.isFinite(m) || m < 1.5 || m > 10) {
      return { ok: false, error: 'viralMultiplier must be a number between 1.5 and 10.' };
    }
    viralMultiplier = Number(m.toFixed(1));
  }

  let postingGapDays: number | null = base.postingGapDays;
  if (body.postingGapDays === null || body.postingGapDays === '') {
    postingGapDays = null;
  } else if (body.postingGapDays !== undefined) {
    const g = Number(body.postingGapDays);
    if (!Number.isFinite(g) || !Number.isInteger(g) || g < 3 || g > 30) {
      return { ok: false, error: 'postingGapDays must be empty or a whole number between 3 and 30.' };
    }
    postingGapDays = g;
  }

  let webhookUrl: string | null = null;
  if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
    const safe = sanitizePublicHttpsUrl(body.webhookUrl.trim());
    if (!safe) {
      return {
        ok: false,
        error: 'webhookUrl must be a valid public https:// URL (localhost and private IPs are blocked).'
      };
    }
    webhookUrl = safe;
  }

  return {
    ok: true,
    config: {
      enabled,
      viralBreakout,
      viralMultiplier,
      reachDrop,
      syncHealth,
      postingGapDays,
      emailEnabled,
      webhookUrl,
      updatedAt: new Date().toISOString()
    }
  };
}

export async function validateBrandAlertConfigInputAsync(
  body: Record<string, unknown>
): Promise<{ ok: true; config: BrandAlertConfig } | { ok: false; error: string }> {
  const syncRes = validateBrandAlertConfigInput(body);
  if (!syncRes.ok) return syncRes;
  if (syncRes.config.webhookUrl) {
    const dnsRes = await verifyPublicHttpsUrlDns(syncRes.config.webhookUrl);
    if (!dnsRes.ok) return { ok: false, error: dnsRes.error };
    syncRes.config.webhookUrl = dnsRes.url;
  }
  return syncRes;
}

function isoWeekKey(dateStr: string): string {
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return dateStr.slice(0, 10);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function shortCaption(title: string | undefined): string {
  const clean = (title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'your recent post';
  return clean.length > 64 ? `${clean.slice(0, 61)}...` : clean;
}

function logAlert(brand:Brand,key:string,state:'triggered'|'suppressed',reason:string,at:string) {
  const history=brand.alertHistory ??= [];
  if(state==='suppressed' && history.some(item=>item.key===key && item.state===state && item.reason===reason)) return;
  history.unshift({id:at+'-'+key+'-'+state,key,state,reason,at});
  brand.alertHistory=history.slice(0,200);
}

export function evaluateBrandAlerts(params: {
  workspace: BeeloftDatabase;
  brand: Brand;
  postInventory?: EvolutionPostRow[];
  oauthCredentials?: OAuthCredentialRow[];
  nowMs?: number;
}): GeneratedAlert[] {
  const { workspace, brand, postInventory, oauthCredentials } = params;
  const config = resolveBrandAlertConfig(brand);
  if (!config.enabled) return [];

  const nowMs = params.nowMs ?? Date.now();
  const timeZone = brand.timezone || 'UTC';
  const today = localDateOf(nowMs, timeZone);
  const weekKey = isoWeekKey(today);
  const ledger = brand.alertLedger ?? {};
  const suppress=(key:string,reason:string)=>logAlert(brand,key,'suppressed',reason,new Date(nowMs).toISOString());
  const out: GeneratedAlert[] = [];

  const connectedSocial = ORGANIC_SOCIAL_NETWORKS.filter((net) => brand.connections[net]?.connected);

  // 1. Viral / Breakout Post Detection (non-story posts within last 72h vs 30d channel median)
  if (config.viralBreakout && connectedSocial.length > 0) {
    const start30 = shiftIsoDate(today, -29);
    const cutoffMs = nowMs - VIRAL_LOOKBACK_HOURS * 3600 * 1000;
    for (const net of connectedSocial) {
      const channelRows = presentPostRows(
        selectPostsPublishedInWindow(workspace, brand, net, start30, today, postInventory).filter(
          (row) => inferContentKind(row) !== 'story'
        ),
        brand.engagementRatioMode
      );
      if (channelRows.length <= VIRAL_MIN_BASELINE_POSTS) {
        suppress('viral:'+net+':'+today,'Fewer than three peer posts');
        continue;
      }

      const unit = chooseUnit(channelRows);
      const { peers } = peerEvidence(channelRows, unit);
      for (const row of channelRows) {
        const pubMs = Date.parse(row.publishedTime ?? '');
        const observed = Date.parse(row.observedAt ?? '');
        if (!Number.isFinite(pubMs) || pubMs < cutoffMs || pubMs > nowMs || observed > nowMs) continue;
        const base = peers.get(row);
        if (!base || base.count < VIRAL_MIN_BASELINE_POSTS || base.median < VIRAL_MIN_MEDIAN) continue;
        const median = base.median;
        const value = score(row, unit);
        if (value === null || value < median * config.viralMultiplier) continue;
        const dedupeKey = `viral:${row.id}`;
        if (ledger[dedupeKey]) { suppress(dedupeKey,'Already sent for this observation'); continue; }

        const mult = Number((value / median).toFixed(1));
        const label = brand.connections[net]?.label ?? net;
        out.push({
          dedupeKey,
          category: 'viral',
          network: net,
          title: `Breakout ${label} post (${mult}x median)`,
          body: `"${shortCaption(row.title)}" hit ${value.toLocaleString('en-US')} ${unit} (${mult}x your ${Math.round(median).toLocaleString('en-US')} median across ${base.count} comparable posts). Reply to comments/DMs quickly or consider boosting while momentum is hot.`
        });
      }
    }
  }

  // 2. Sharp Reach Drop Detection (>=50% drop on last 3 measured days vs prior 7 measured days)
  if (config.reachDrop && connectedSocial.length > 0) {
    const blogKey = String(brand.blogId);
    for (const net of connectedSocial) {
      const currentAcct = connectedAccountKey(brand, net);
      if (!currentAcct || !importsMetric(net, 'reach', currentAcct)) continue;
      const calendar = ['instagram', 'facebook', 'threads'].includes(net) ? META_REPORTING_TIME_ZONE : timeZone;
      const lastDay = shiftIsoDate(localDateOf(nowMs, calendar), -1);
      const rawSeries = workspace.metricsSeries?.[blogKey]?.[net] ?? [];
      const byDate = new Map(rawSeries.filter(pt => rowAccountKey(pt, currentAcct, net) === currentAcct
        && pt.date <= lastDay && fieldMeasured(pt, 'reach')).map(pt => [pt.date, pt]));
      const measuredDays = Array.from({ length: 10 }, (_, i) => byDate.get(shiftIsoDate(lastDay, i - 9)))
        .filter((pt): pt is NonNullable<typeof pt> => !!pt);
      if (measuredDays.length !== 10) {
        suppress('drop:'+net+':'+currentAcct+':'+lastDay,measuredDays.length+' of 10 completed days measured');
        const latest = [...byDate.keys()].sort().at(-1);
        const key = `health:reach:${net}:${currentAcct}:${latest ?? 'none'}`;
        if (config.syncHealth && byDate.size >= 7 && !ledger[key]) out.push({
          dedupeKey: key, category: 'sync_health', network: net,
          title: `${brand.connections[net].label} reach data is incomplete`,
          body: `Reach was measured on ${measuredDays.length} of 10 completed days through ${lastDay}. Check the account sync before comparing performance.`
        });
        continue;
      }
      const dedupeKey = `drop:${net}:${currentAcct}:${lastDay}`;
      const recent3 = measuredDays.slice(-3);
      const prior7 = measuredDays.slice(0, 7);
      const recentAvg = recent3.reduce((acc, p) => acc + p.reach, 0) / recent3.length;
      const priorAvg = prior7.reduce((acc, p) => acc + p.reach, 0) / prior7.length;
      if (priorAvg < REACH_DROP_MIN_BASELINE_AVG) continue;

      const dropPct = Math.round(((priorAvg - recentAvg) / priorAvg) * 100);
      if (recentAvg <= priorAvg / 2) {
        if (ledger[dedupeKey]) { suppress(dedupeKey,'Already sent for this observation'); continue; }
        const label = brand.connections[net]?.label ?? net;
        out.push({
          dedupeKey,
          category: 'reach_drop',
          network: net,
          title: `${label} reach dropped ${dropPct}% vs prior week`,
          body: `Your last 3 measured days averaged ${Math.round(recentAvg).toLocaleString('en-US')} reach/day vs ${Math.round(priorAvg).toLocaleString('en-US')}/day across the prior ${prior7.length} days on ${brand.name}.`
        });
      }
    }
  }

  // 3. OAuth Token & Sync Health Alerts (at most once per channel per day)
  if (config.syncHealth) {
    const credByNet = new Map<NetworkKey, OAuthCredentialRow>();
    for (const c of oauthCredentials ?? []) {
      if (c.blogId === brand.blogId) credByNet.set(c.network, c);
    }
    for (const conn of Object.values(brand.connections)) {
      if (!conn.connected || conn.network === 'web') continue;
      const dedupeKey = `health:${conn.network}:${today}`;
      if (conn.verified === false) {
        if (ledger[dedupeKey]) { suppress(dedupeKey,'Already sent for this observation'); continue; }
        out.push({
          dedupeKey,
          category: 'sync_health',
          network: conn.network,
          title: `${conn.label} needs OAuth reconnection`,
          body: `${conn.label} on ${brand.name} is not verified, so daily metrics and automatic archiving cannot sync. Reconnect it in Brand Connections.`
        });
        continue;
      }

      const cred = credByNet.get(conn.network);
      if (cred?.expiresAt) {
        const expMs = Date.parse(cred.expiresAt);
        if (Number.isFinite(expMs) && expMs - nowMs <= TOKEN_EXPIRY_WARNING_MS) {
        if (ledger[dedupeKey]) { suppress(dedupeKey,'Already sent for this observation'); continue; }
          const expired = expMs <= nowMs;
          const hoursLeft = Math.max(1, Math.round((expMs - nowMs) / 3600000));
          out.push({
            dedupeKey,
            category: 'sync_health',
            network: conn.network,
            title: expired ? `${conn.label} access token expired` : `${conn.label} access token expiring soon`,
            body: expired
              ? `The OAuth token for ${conn.label} on ${brand.name} has expired. Reconnect in Brand Connections to resume auto-sync.`
              : `The OAuth token for ${conn.label} on ${brand.name} expires in about ${hoursLeft}h. Reconnect in Brand Connections to avoid sync gaps.`
          });
        }
      }
    }
  }

  // 4. Posting Streak Gap Alert (once per ISO week if brand has prior posts but 0 in last N days)
  if (config.postingGapDays !== null && connectedSocial.length > 0) {
    const dedupeKey = `gap:${weekKey}`;
    if (!ledger[dedupeKey]) {
      const gapStart = shiftIsoDate(today, -(config.postingGapDays - 1));
      const lookback90 = shiftIsoDate(today, -89);
      const recent90 = selectPostsPublishedInWindow(workspace, brand, null, lookback90, today, postInventory).filter(
        (r) => inferContentKind(r) !== 'story' && connectedSocial.includes(r.network)
      );
      if (recent90.length > 0) {
        const inGapWindow = recent90.filter((r) => r.publishedAt.slice(0, 10) >= gapStart);
        if (inGapWindow.length === 0) {
          out.push({
            dedupeKey,
            category: 'posting_gap',
            title: `No social posts in the last ${config.postingGapDays} days`,
            body: `${brand.name} has not published a non-story post or reel in ${config.postingGapDays} days. Queue your next post in Planner to keep audience momentum steady.`
          });
        }
      }
    }
  }

  return out;
}

export function recordAlertsInWorkspace(
  workspace: BeeloftDatabase,
  brand: Brand,
  alerts: GeneratedAlert[],
  nowIso: string
): number {
  if (alerts.length === 0) return 0;
  brand.alertLedger ??= {};
  let added = 0;
  for (const alert of alerts) {
    if (alert.category !== 'test' && brand.alertLedger[alert.dedupeKey]) continue;
    if (alert.category !== 'test') {
      logAlert(brand,alert.dedupeKey,'triggered',alert.title+' '+alert.body,nowIso);
      brand.alertLedger[alert.dedupeKey] = nowIso;
    }
    workspace.notifications.unshift({
      id: `ntf-alert-${alert.category}-${Date.parse(nowIso) || Date.now()}-${added}`,
      blogId: brand.blogId,
      title: alert.title,
      body: alert.body,
      category: 'unread',
      createdAt: nowIso,
      read: false
    });
    added += 1;
  }
  workspace.notifications = workspace.notifications.slice(0, 50);

  const ledgerEntries = Object.entries(brand.alertLedger);
  if (ledgerEntries.length > MAX_LEDGER_ENTRIES) {
    ledgerEntries.sort((a, b) => a[1].localeCompare(b[1]));
    brand.alertLedger = Object.fromEntries(ledgerEntries.slice(ledgerEntries.length - MAX_LEDGER_ENTRIES));
  }
  return added;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export async function dispatchExternalAlerts(params: {
  env?: EdgeEnv;
  ownerEmail?: string | null;
  brand: Brand;
  config: BrandAlertConfig;
  alerts: GeneratedAlert[];
}): Promise<ExternalAlertDeliveryResult> {
  const { env, ownerEmail, brand, config, alerts } = params;
  const result: ExternalAlertDeliveryResult = { emailSent: false, webhookStatus: null };
  if (alerts.length === 0) return result;

  const summaryLines = alerts.map((a) => `- [${a.category.toUpperCase()}] ${a.title}: ${a.body}`).join('\n');

  if (config.emailEnabled && ownerEmail) {
    try {
      const subject =
        alerts.length === 1
          ? `[Voution] ${alerts[0].title}`
          : `[Voution] ${alerts.length} proactive alerts for ${brand.name}`;
      const mailRes = await sendTransactionalEmail(env, {
        to: ownerEmail,
        subject,
        text: `Proactive alerts for ${brand.name}:\n\n${summaryLines}\n\nOpen Voution to review details.`,
        html: `<p><strong>Proactive alerts for ${escapeHtml(brand.name)}</strong></p><ul>${alerts
          .map((a) => `<li><strong>${escapeHtml(a.title)}</strong><br/>${escapeHtml(a.body)}</li>`)
          .join('')}</ul>`
      });
      result.emailSent = mailRes.delivered;
      if (!mailRes.delivered && mailRes.detail) result.emailError = mailRes.detail;
    } catch (err) {
      result.emailError = err instanceof Error ? err.message : 'Unable to send alert email.';
    }
  }

  if (config.webhookUrl) {
    const dnsCheck = await verifyPublicHttpsUrlDns(config.webhookUrl);
    if (!dnsCheck.ok) {
      result.webhookError = `Webhook URL blocked by SSRF policy (${dnsCheck.error})`;
    } else {
      const textPayload = `Voution alerts for ${brand.name}:\n${summaryLines}`;
      try {
        const res = await fetchWithTimeout(dnsCheck.url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'Voution',
            brandId: brand.blogId,
            brandName: brand.name,
            text: textPayload,
            content: textPayload,
            alerts: alerts.map((a) => ({
              category: a.category,
              network: a.network ?? null,
              title: a.title,
              body: a.body
            }))
          })
        });
        result.webhookStatus = res.status;
        if (!res.ok) result.webhookError = `Webhook returned HTTP ${res.status}.`;
      } catch (err) {
        result.webhookError = err instanceof Error ? err.message : 'Webhook request failed.';
      }
    }
  }

  return result;
}
