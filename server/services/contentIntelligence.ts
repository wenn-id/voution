import { chooseUnit, score, exposureBucket, interactionBasis, peerEvidence } from './postEvidence.js';
import type {
  Brand,
  BrandContentIntelligence,
  ContentPillarRule,
  ContentPillarSummary,
  CrossChannelMirrorGroup,
  EvolutionPostRow,
  MirrorChannelEntry,
  MirrorPlatformScore,
  NetworkKey
} from '../types.js';
import { inferContentKind } from './contentInsights.js';

const PILLAR_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316', '#6366f1'];
const UNCATEGORIZED_COLOR = '#94a3b8';

export const DEFAULT_CONTENT_PILLARS: ContentPillarRule[] = [
  {
    id: 'education',
    label: 'Education & Tips',
    color: '#3b82f6',
    keywords: ['tips', 'cara', 'tutorial', 'panduan', 'belajar', 'edukasi', 'guide', 'how to', 'kenapa', 'fakta', 'trik', 'langkah', 'rahasia']
  },
  {
    id: 'promo',
    label: 'Promo & Offer',
    color: '#f59e0b',
    keywords: ['promo', 'diskon', 'sale', 'voucher', 'gratis', 'order', 'beli', 'harga', 'paket', 'flash', 'checkout', 'keranjang', 'link di bio', 'pesan', 'terbatas']
  },
  {
    id: 'proof',
    label: 'Social Proof',
    color: '#10b981',
    keywords: ['testimoni', 'review', 'ulasan', 'pelanggan', 'customer', 'client', 'klien', 'hasil', 'before', 'after', 'terjual', 'sold', 'terbukti', 'feedback']
  },
  {
    id: 'bts',
    label: 'Behind the Scenes',
    color: '#8b5cf6',
    keywords: ['behind', 'bts', 'proses', 'produksi', 'tim', 'team', 'packing', 'dapur', 'hari ini', 'vlog', 'cerita', 'daily', 'rutinitas']
  },
  {
    id: 'community',
    label: 'Community & Engagement',
    color: '#ec4899',
    keywords: ['tanya', 'komen', 'comment', 'pilih', 'vote', 'poll', 'giveaway', 'kuis', 'quiz', 'menurut', 'setuju', 'share', 'tag teman']
  }
];

const MIRROR_WINDOW_MS = 72 * 3600 * 1000;
const MIRROR_MIN_TOKENS = 3;
const MIRROR_MIN_JACCARD = 0.55;
const MAX_PILLAR_OVERRIDES = 500;

export function resolveBrandPillars(brand: Brand): { rules: ContentPillarRule[]; isDefault: boolean } {
  const custom = Array.isArray(brand.contentPillars) && brand.contentPillars.length > 0 ? brand.contentPillars : null;
  if (!custom) {
    return {
      rules: DEFAULT_CONTENT_PILLARS.map((r) => ({ ...r, keywords: [...r.keywords] })),
      isDefault: true
    };
  }
  return {
    rules: custom.map((r, idx) => ({
      id: r.id,
      label: r.label,
      keywords: [...r.keywords],
      color: r.color || PILLAR_PALETTE[idx % PILLAR_PALETTE.length]
    })),
    isDefault: false
  };
}

export function validateContentPillarsInput(
  body: Record<string, unknown>
): { ok: true; rules: ContentPillarRule[] | null } | { ok: false; error: string } {
  if (body.resetToDefault === true || body.pillars === null) {
    return { ok: true, rules: null };
  }
  if (!Array.isArray(body.pillars) || body.pillars.length === 0 || body.pillars.length > 12) {
    return { ok: false, error: 'pillars must be an array of 1 to 12 pillar rules.' };
  }
  const seen = new Set<string>();
  const out: ContentPillarRule[] = [];
  for (let i = 0; i < body.pillars.length; i += 1) {
    const raw = (body.pillars[i] ?? {}) as Record<string, unknown>;
    const label = String(raw.label ?? '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > 40) {
      return { ok: false, error: 'Each pillar label must be 1 to 40 characters.' };
    }
    const rawId = String(raw.id ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const id = rawId || label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `pillar-${i + 1}`;
    if (id === 'uncategorized' || id.length > 40 || seen.has(id)) {
      return { ok: false, error: `Invalid or duplicate pillar id "${id}".` };
    }
    seen.add(id);

    const rawKeywords = Array.isArray(raw.keywords)
      ? raw.keywords
      : typeof raw.keywords === 'string'
        ? raw.keywords.split(',')
        : [];
    const keywords = Array.from(
      new Set(
        rawKeywords
          .map((k) => String(k ?? '').replace(/\s+/g, ' ').trim().toLowerCase())
          .filter((k) => k.length >= 2 && k.length <= 40)
      )
    ).slice(0, 30);
    if (keywords.length === 0) {
      return { ok: false, error: `Pillar "${label}" must include at least 1 keyword (2+ chars).` };
    }
    const rawColor = typeof raw.color === 'string' ? raw.color.trim() : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : PILLAR_PALETTE[i % PILLAR_PALETTE.length];
    out.push({ id, label, keywords, color });
  }
  return { ok: true, rules: out };
}

export function validatePillarOverrideInput(
  body: Record<string, unknown>,
  brand: Brand
): { ok: true; postId: string; pillarId: string | null } | { ok: false; error: string } {
  const postId = String(body.postId ?? '').trim();
  if (!postId || postId.length > 140) {
    return { ok: false, error: 'postId is required (max 140 chars).' };
  }
  if (body.pillarId === null || body.pillarId === undefined || body.pillarId === '') {
    return { ok: true, postId, pillarId: null };
  }
  const pillarId = String(body.pillarId).trim().toLowerCase();
  const { rules } = resolveBrandPillars(brand);
  const allowed = new Set<string>(['uncategorized', ...rules.map((r) => r.id)]);
  if (!allowed.has(pillarId)) {
    return { ok: false, error: `Unknown pillarId "${pillarId}".` };
  }
  return { ok: true, postId, pillarId };
}

export function applyPillarOverride(
  existing: Record<string, string> | undefined,
  postId: string,
  pillarId: string | null
): Record<string, string> {
  const next: Record<string, string> = { ...(existing ?? {}) };
  delete next[postId];
  if (pillarId !== null) {
    next[postId] = pillarId;
  }
  const entries = Object.entries(next);
  if (entries.length > MAX_PILLAR_OVERRIDES) {
    return Object.fromEntries(entries.slice(entries.length - MAX_PILLAR_OVERRIDES));
  }
  return next;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const KEYWORD_REGEX_CACHE = new Map<string, RegExp>();
const MAX_KEYWORD_REGEX_CACHE = 1024;

function keywordRegexFor(cleanKw: string): RegExp {
  let re = KEYWORD_REGEX_CACHE.get(cleanKw);
  if (!re) {
    re = new RegExp(`(?:^|[^\\p{L}\\p{N}_])#?${escapeRegex(cleanKw)}(?:$|[^\\p{L}\\p{N}_])`, 'iu');
    if (KEYWORD_REGEX_CACHE.size >= MAX_KEYWORD_REGEX_CACHE) KEYWORD_REGEX_CACHE.clear();
    KEYWORD_REGEX_CACHE.set(cleanKw, re);
  }
  return re;
}

export function classifyPostPillar(
  row: Pick<EvolutionPostRow, 'id' | 'providerPostId' | 'title'>,
  rules: ContentPillarRule[],
  overrides?: Record<string, string>,
  preindexedRules?: Map<string, ContentPillarRule>
): { pillarId: string; pillarLabel: string; source: 'manual' | 'auto' | 'uncategorized' } {
  const overrideId = overrides?.[row.id] ?? (row.providerPostId ? overrides?.[row.providerPostId] : undefined);
  if (overrideId) {
    if (overrideId === 'uncategorized') {
      return { pillarId: 'uncategorized', pillarLabel: 'Uncategorized', source: 'manual' };
    }
    const matchedRule = preindexedRules
      ? preindexedRules.get(overrideId)
      : rules.find((r) => r.id === overrideId);
    if (matchedRule) {
      return { pillarId: matchedRule.id, pillarLabel: matchedRule.label, source: 'manual' };
    }
  }

  const text = (row.title || '').toLowerCase();
  if (!text.trim()) {
    return { pillarId: 'uncategorized', pillarLabel: 'Uncategorized', source: 'uncategorized' };
  }

  let bestRule: ContentPillarRule | null = null;
  let bestHits = 0;
  for (const rule of rules) {
    let hits = 0;
    for (const kw of rule.keywords) {
      const cleanKw = kw.replace(/^#/, '').trim();
      if (!cleanKw) continue;
      if (cleanKw.includes(' ')) {
        if (text.includes(cleanKw)) hits += 1;
      } else {
        // Fast substring reject before running Unicode boundary RegExp.
        if (text.includes(cleanKw) && keywordRegexFor(cleanKw).test(text)) hits += 1;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestRule = rule;
    }
  }

  if (bestRule && bestHits > 0) {
    return { pillarId: bestRule.id, pillarLabel: bestRule.label, source: 'auto' };
  }
  return { pillarId: 'uncategorized', pillarLabel: 'Uncategorized', source: 'uncategorized' };
}

export function normalizeCaptionTokens(title: string | undefined): Set<string> {
  const cleaned = (title || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/@[\p{L}\p{N}_.]+/gu, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim();
  const tokens = cleaned
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && tok !== 'untitled');
  return new Set(tokens);
}

export function captionJaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size < MIRROR_MIN_TOKENS || b.size < MIRROR_MIN_TOKENS) return 0;
  let intersection = 0;
  for (const tok of a) {
    if (b.has(tok)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function postTimestampMs(row: EvolutionPostRow): number {
  const raw = row.publishedTime || `${row.publishedAt.slice(0, 10)}T12:00:00Z`;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function avgNullable(values: Array<number | null | undefined>, digits = 0): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return digits === 0 ? Math.round(mean) : Number(mean.toFixed(digits));
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function headlineOf(title: string | undefined): string {
  const firstLine = (title || '').split(/\r?\n+/)[0]?.replace(/\s+/g, ' ').trim() || '';
  if (!firstLine) return 'Untitled post';
  return firstLine.length > 96 ? `${firstLine.slice(0, 93)}...` : firstLine;
}

function toMirrorEntry(row: EvolutionPostRow, brand: Brand): MirrorChannelEntry {
  return {
    postId: row.id,
    network: row.network,
    networkLabel: brand.connections[row.network]?.label ?? row.network,
    format: row.format || 'Post',
    publishedAt: row.publishedAt.slice(0, 10),
    permalink: row.permalink ?? null,
    reach: typeof row.reach === 'number' ? row.reach : null,
    impressions: score(row, 'impressions'),
    views: score(row, 'views'),
    exposure: exposureBucket(row),
    interactionBasis: interactionBasis(row),
    interactions: typeof row.interactions === 'number' ? row.interactions : null,
    engagementRate: typeof row.engagementRate === 'number' ? row.engagementRate : null
  };
}

function evaluateMirrorWinner(channels: MirrorChannelEntry[]): {
  winnerNetwork: NetworkKey | null;
  winnerMetric: 'reach' | 'views' | 'impressions' | 'interactions' | null;
  winnerRatio: number | null;
} {
  const candidates: Array<{ metric: 'reach' | 'views' | 'impressions' | 'interactions'; read: (c: MirrorChannelEntry) => number | null }> = [
    { metric: 'reach', read: (c) => c.reach },
    { metric: 'impressions', read: (c) => c.impressions },
    { metric: 'views', read: (c) => c.views },
    { metric: 'interactions', read: (c) => c.interactions }
  ];
  const comparableAge = channels[0]?.exposure && channels.every(c => c.exposure === channels[0].exposure);
  if (!comparableAge) return { winnerNetwork: null, winnerMetric: null, winnerRatio: null };
  for (const cand of candidates) {
    if (cand.metric === 'interactions' && (!channels[0].interactionBasis ||
        !channels.every(c => c.interactionBasis === channels[0].interactionBasis))) continue;
    const measured = channels
      .map((c) => ({ network: c.network, value: cand.read(c) }))
      .filter((x): x is { network: NetworkKey; value: number } => x.value !== null && x.value >= 0)
      .sort((a, b) => b.value - a.value);
    if (measured.length < 2 || measured.length !== channels.length) continue;
    if (measured[0].value === 0 || measured[0].value === measured[1].value) {
      return { winnerNetwork: null, winnerMetric: cand.metric, winnerRatio: null };
    }
    const ratio = measured[1].value > 0 ? Number((measured[0].value / measured[1].value).toFixed(1)) : null;
    return {
      winnerNetwork: measured[0].network,
      winnerMetric: cand.metric,
      winnerRatio: ratio
    };
  }
  return { winnerNetwork: null, winnerMetric: null, winnerRatio: null };
}

export function buildBrandContentIntelligence(params: {
  brand: Brand;
  rows: EvolutionPostRow[];
}): BrandContentIntelligence {
  const { brand } = params;
  const { rules, isDefault } = resolveBrandPillars(brand);
  const overrides = brand.postPillarOverrides;

  // Exclude 24h Stories so lifetime post/reel topics and cross-channel mirrors stay apples-to-apples.
  const rows = params.rows.filter((row) => inferContentKind(row) !== 'story');

  const scoreUnit = chooseUnit(rows);
  const scoreOf = (row: EvolutionPostRow) => score(row, scoreUnit);
  const evidence = peerEvidence(rows, scoreUnit);
  const allScores = rows.map(scoreOf).filter((v): v is number => v !== null && v >= 0);
  const medianScore = medianOf(allScores);

  const postPillars: BrandContentIntelligence['postPillars'] = {};
  const byPillar = new Map<string, { label: string; color: string; rows: EvolutionPostRow[] }>();
  for (const r of rules) {
    byPillar.set(r.id, { label: r.label, color: r.color || PILLAR_PALETTE[0], rows: [] });
  }

  for (const row of rows) {
    const cls = classifyPostPillar(row, rules, overrides);
    postPillars[row.id] = cls;
    const bucket = byPillar.get(cls.pillarId) ?? {
      label: cls.pillarLabel,
      color: UNCATEGORIZED_COLOR,
      rows: []
    };
    bucket.rows.push(row);
    byPillar.set(cls.pillarId, bucket);
  }

  const totalClassifiedPosts = rows.length;
  const pillars: ContentPillarSummary[] = [];
  for (const [id, bucket] of byPillar.entries()) {
    if (bucket.rows.length === 0 && id === 'uncategorized') continue;
    const scores = bucket.rows.map(scoreOf).filter((v): v is number => v !== null && v >= 0);
    const liftVsMedianPct = evidence.lift(bucket.rows);
    pillars.push({
      id,
      label: bucket.label,
      color: bucket.color,
      postsCount: bucket.rows.length,
      sharePct: totalClassifiedPosts > 0 ? Number(((bucket.rows.length / totalClassifiedPosts) * 100).toFixed(1)) : 0,
      measuredCount: scores.length,
      avgReach: avgNullable(bucket.rows.map((r) => r.reach)),
      avgViews: avgNullable(bucket.rows.map(r => score(r, 'views'))),
      avgEngagementRate: avgNullable(bucket.rows.map((r) => r.engagementRate), 2),
      liftVsMedianPct,
      smallSample: scores.length < 3
    });
  }

  pillars.sort((a, b) => {
    if (a.id === 'uncategorized' && b.id !== 'uncategorized') return 1;
    if (b.id === 'uncategorized' && a.id !== 'uncategorized') return -1;
    const la = a.liftVsMedianPct ?? -Infinity;
    const lb = b.liftVsMedianPct ?? -Infinity;
    if (la !== lb) return lb - la;
    return b.postsCount - a.postsCount || a.label.localeCompare(b.label);
  });

  const topCandidate = pillars.find(p => p.id !== 'uncategorized' && (p.liftVsMedianPct ?? 0) > 0);
  const topPillar = topCandidate
    ? { id: topCandidate.id, label: topCandidate.label, postsCount: topCandidate.postsCount, liftVsMedianPct: topCandidate.liftVsMedianPct }
    : null;

  // Cross-Channel Mirror Comparison
  const mirrors: CrossChannelMirrorGroup[] = [];
  const consumedIds = new Set<string>();

  // Step A: exact plannerPostId grouping across >=2 distinct networks.
  const byPlanner = new Map<string, EvolutionPostRow[]>();
  for (const row of rows) {
    const pid = row.plannerPostId?.trim();
    if (!pid) continue;
    const list = byPlanner.get(pid) ?? [];
    list.push(row);
    byPlanner.set(pid, list);
  }
  for (const [plannerId, list] of byPlanner.entries()) {
    const uniqueByNet = new Map<NetworkKey, EvolutionPostRow>();
    for (const r of list) {
      if (!uniqueByNet.has(r.network)) uniqueByNet.set(r.network, r);
    }
    if (uniqueByNet.size < 2) continue;
    const members = Array.from(uniqueByNet.values()).sort((a, b) => postTimestampMs(b) - postTimestampMs(a));
    for (const m of members) consumedIds.add(m.id);
    const channels = members.map((m) => toMirrorEntry(m, brand));
    const winner = evaluateMirrorWinner(channels);
    const primary = members[0];
    const pInfo = postPillars[primary.id] ?? { pillarId: 'uncategorized', pillarLabel: 'Uncategorized' };
    mirrors.push({
      groupId: `planner-${plannerId}`,
      headline: headlineOf(primary.title),
      pillarId: pInfo.pillarId,
      pillarLabel: pInfo.pillarLabel,
      matchBasis: 'planner',
      similarityPct: 100,
      publishedDate: primary.publishedAt.slice(0, 10),
      ...winner,
      channels
    });
  }

  // Step B: caption token Jaccard >= 0.55 within 72h across distinct networks.
  const remaining = rows
    .filter((r) => !consumedIds.has(r.id))
    .map((row) => ({ row, ts: postTimestampMs(row), tokens: normalizeCaptionTokens(row.title) }))
    .filter((item) => item.tokens.size >= MIRROR_MIN_TOKENS)
    .sort((a, b) => b.ts - a.ts);

  const usedIdx = new Set<number>();
  for (let i = 0; i < remaining.length; i += 1) {
    if (usedIdx.has(i)) continue;
    const seed = remaining[i];
    const groupMembers = [seed];
    const seenNets = new Set<NetworkKey>([seed.row.network]);
    let minSim = 1;

    for (let j = i + 1; j < remaining.length; j += 1) {
      if (usedIdx.has(j)) continue;
      const cand = remaining[j];
      if (seenNets.has(cand.row.network)) continue;
      if (seed.ts - cand.ts > MIRROR_WINDOW_MS) break;
      const sim = captionJaccardSimilarity(seed.tokens, cand.tokens);
      if (sim >= MIRROR_MIN_JACCARD) {
        groupMembers.push(cand);
        seenNets.add(cand.row.network);
        if (sim < minSim) minSim = sim;
        usedIdx.add(j);
      }
    }

    if (groupMembers.length >= 2) {
      usedIdx.add(i);
      const members = groupMembers.map((g) => g.row);
      const channels = members.map((m) => toMirrorEntry(m, brand));
      const winner = evaluateMirrorWinner(channels);
      const primary = members[0];
      const pInfo = postPillars[primary.id] ?? { pillarId: 'uncategorized', pillarLabel: 'Uncategorized' };
      mirrors.push({
        groupId: `sim-${primary.id}`,
        headline: headlineOf(primary.title),
        pillarId: pInfo.pillarId,
        pillarLabel: pInfo.pillarLabel,
        matchBasis: 'caption_similarity',
        similarityPct: Math.round(minSim * 100),
        publishedDate: primary.publishedAt.slice(0, 10),
        ...winner,
        channels
      });
    }
  }

  mirrors.sort((a, b) => b.publishedDate.localeCompare(a.publishedDate));

  // Platform mirror scoreboard across all paired mirrors
  const boardMap = new Map<NetworkKey, { label: string; appearances: number; wins: number; reaches: Array<number | null>; views: Array<number | null> }>();
  for (const g of mirrors) {
    if (!g.winnerMetric) continue;
    for (const ch of g.channels) {
      const cur = boardMap.get(ch.network) ?? {
        label: ch.networkLabel,
        appearances: 0,
        wins: 0,
        reaches: [],
        views: []
      };
      cur.appearances += 1;
      if (g.winnerNetwork === ch.network) cur.wins += 1;
      cur.reaches.push(ch.reach);
      cur.views.push(ch.views);
      boardMap.set(ch.network, cur);
    }
  }
  const mirrorScoreboard: MirrorPlatformScore[] = Array.from(boardMap.entries())
    .map(([network, stat]) => ({
      network,
      networkLabel: stat.label,
      appearances: stat.appearances,
      wins: stat.wins,
      avgReach: avgNullable(stat.reaches),
      avgViews: avgNullable(stat.views)
    }))
    .sort((a, b) => b.wins - a.wins || b.appearances - a.appearances || a.networkLabel.localeCompare(b.networkLabel));

  return {
    pillarsConfigured: rules,
    isDefaultPillars: isDefault,
    totalClassifiedPosts,
    medianScore,
    scoreUnit,
    pillars,
    topPillar,
    postPillars,
    mirrors,
    mirrorScoreboard
  };
}
