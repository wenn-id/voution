import { checkpoint, dueCheckpoint } from './analyticsEvidence.js';
import type { PostInventoryDepth, PlatformRepository, BeeloftDatabase, Brand, EvolutionPostRow, NetworkKey, PostDeliveryResult, PostInventoryState } from '../types.js';
import { connectedAccountKey, UNATTRIBUTED_ACCOUNT } from './metricAccounts.js';
import { getNetworkSnapshot } from './metricSnapshots.js';
import { buildUnmeasuredPostRow } from './postMetrics.js';
import { brandDayOfTimestamp, localDateOf, resolveLocalDayBounds, shiftIsoDate } from './reportingDay.js';

/**
 * Publication inventory: one row per (brand, provider account, network, provider post).
 *
 * - A planner delivery receipt and the same post imported later from the provider are ONE row,
 *   matched by the provider's post ID.
 * - Rows of different brands never share an identity, even when two brands connect the same account.
 * - Retention is per brand and channel, never one workspace-wide list, so activity on one brand
 *   cannot evict another brand's posts.
 */

/** Networks whose connector imports a dated post inventory. */
export const POST_INVENTORY_NETWORKS: NetworkKey[] = [
  'instagram',
  'facebook',
  'youtube',
  'twitter',
  'tiktok',
  'bluesky',
  'threads',
  'twitch'
];

/** Rows kept per brand and channel inside workspace JSON mirror (newest first). */
export const POST_ROWS_PER_CHANNEL = 60;
/** Rows backfilled per brand and channel into dedicated D1 post_inventory (covers full 90d window). */
export const POST_INVENTORY_TABLE_CAP = 300;
/** How far back a connector pages the provider inventory. */
export const POST_INVENTORY_LOOKBACK_DAYS = 90;
/** Continuation pages requested per sync, after the newest page. */
export const POST_INVENTORY_BACKFILL_PAGES = 2;
/** Safety ceiling for one workspace document; trimming is spread fairly and never empties a channel. */
export const POST_ROWS_WORKSPACE_CEILING = 360;
export const POST_ROWS_CHANNEL_FLOOR = 15;

const EXT_ID = /^ext-[a-z]+-(.+)$/;

/** Provider post ID of a row. Imported rows written before the field existed carry it in their id. */
export function providerPostIdOf(row: Pick<EvolutionPostRow, 'id' | 'providerPostId'>): string | undefined {
  if (typeof row.providerPostId === 'string' && row.providerPostId) return row.providerPostId;
  const m = EXT_ID.exec(row.id);
  return m ? m[1] : undefined;
}

/** Stable primary key inside a (blogId, network) post inventory partition. */
export function providerDeliveryKey(
  network: NetworkKey,
  providerPostId: string | undefined,
  accountId?: string,
  telegramChatId?: string
): string | undefined {
  const pid = providerPostId?.trim();
  if (!pid) return undefined;
  if (network === 'telegram') {
    const chatId = telegramChatId?.trim() || accountId?.trim();
    return chatId ? `chat:${JSON.stringify([chatId, pid])}` : undefined;
  }
  return `pid:${pid}`;
}

export function postInventoryKeyOf(
  row: Pick<EvolutionPostRow, 'id' | 'providerPostId' | 'network' | 'accountId' | 'telegramChatId'>
): string {
  return providerDeliveryKey(row.network, providerPostIdOf(row), row.accountId, row.telegramChatId) ?? `row:${row.id}`;
}

/** Stamps connected account and provider post identity onto rows observed from a connector. */
export function normalizeObservedPostRows(
  brand: Brand | undefined,
  network: NetworkKey,
  rows: EvolutionPostRow[]
): EvolutionPostRow[] {
  const accountId = connectedAccountKey(brand, network);
  return rows.map((row) => {
    const providerPostId = providerPostIdOf(row);
    return {
      ...row,
      ...(!row.accountId && accountId ? { accountId } : {}),
      ...(providerPostId ? { providerPostId } : {})
    };
  });
}

// Retrieval errors travel with this request's rows, independently of the provider sync cursor.
// Keep table-wide depth independent of the date filter and workspace merge.
const tableDepth = new WeakMap<EvolutionPostRow[], PostInventoryDepth[]>();
const incompleteReads = new WeakMap<EvolutionPostRow[], Set<NetworkKey>>();
export function markInventoryIncomplete(rows: EvolutionPostRow[], network: NetworkKey): void {
  const networks = incompleteReads.get(rows) ?? new Set<NetworkKey>();
  networks.add(network);
  incompleteReads.set(rows, networks);
}

export async function readPostWindow(repo: PlatformRepository, brand: Brand, dateFrom: string, dateTo: string,
  network?: NetworkKey, compare?: { dateFrom: string; dateTo: string } | null) {
  const first = compare && compare.dateFrom < dateFrom ? compare.dateFrom : dateFrom;
  const last = compare && compare.dateTo > dateTo ? compare.dateTo : dateTo;
  const bounds = resolveLocalDayBounds(first, last, brand.timezone);
  // Include legacy date-only rows at UTC midnight. Apply exact brand dates after retrieval.
  const rows = await repo.listPostInventory(brand.blogId, {
    network, allPages: true, limit: 500,
    sinceIso: [bounds.sinceIso, first + 'T00:00:00.000Z'].sort()[0],
    untilIso: [bounds.untilInclusiveIso, last + 'T23:59:59.999Z'].sort()[1]
  });
  const selected = rows.filter(row => {
    const day = postLocalDate(row, brand.timezone);
    return day >= first && day <= last;
  });
  for (const net of incompleteReads.get(rows) ?? []) markInventoryIncomplete(selected, net);
  tableDepth.set(selected, await repo.postInventoryDepth(brand.blogId, network));
  return selected;
}

export function recentPostWindow(repo: PlatformRepository, brand: Brand, nowMs = Date.now()) {
  const today = localDateOf(nowMs, brand.timezone);
  return readPostWindow(repo, brand, shiftIsoDate(today, -89), today);
}

/** Publication instant of a row (date-only legacy rows resolve to their UTC midnight). */
export function postInstant(row: Pick<EvolutionPostRow, 'publishedAt' | 'publishedTime'>): string {
  if (row.publishedTime && Number.isFinite(Date.parse(row.publishedTime))) return row.publishedTime;
  return `${row.publishedAt.slice(0, 10)}T00:00:00.000Z`;
}

/** Publication day in the brand's reporting timezone (legacy date-only rows keep their stored date). */
export function postLocalDate(
  row: Pick<EvolutionPostRow, 'publishedAt' | 'publishedTime'>,
  timeZone?: string | null
): string {
  if (row.publishedTime) {
    const ms = Date.parse(row.publishedTime);
    if (Number.isFinite(ms)) return localDateOf(ms, timeZone);
  }
  return row.publishedAt.slice(0, 10);
}

function sameAccount(a: string | undefined, b: string | undefined): boolean {
  return !a || !b || a === b;
}

function isUnmeasuredReceipt(row: EvolutionPostRow): boolean {
  return row.metricsSource === 'published_not_yet_measured';
}

function findExistingIndex(rows: EvolutionPostRow[], incoming: EvolutionPostRow): number {
  const pid = providerPostIdOf(incoming);
  const key = providerDeliveryKey(incoming.network, pid, incoming.accountId, incoming.telegramChatId);
  if (key) {
    const byProvider = rows.findIndex(
      (row) =>
        row.blogId === incoming.blogId &&
        row.network === incoming.network &&
        providerDeliveryKey(row.network, providerPostIdOf(row), row.accountId, row.telegramChatId) === key &&
        (row.network === 'telegram' || sameAccount(row.accountId, incoming.accountId))
    );
    if (byProvider >= 0) return byProvider;
  }
  return rows.findIndex(
    (row) =>
      row.blogId === incoming.blogId &&
      row.network === incoming.network &&
      row.id === incoming.id &&
      sameAccount(row.accountId, incoming.accountId) &&
      (row.network !== 'telegram' ||
        sameAccount(row.telegramChatId || row.accountId, incoming.telegramChatId || incoming.accountId))
  );
}

function bucketKey(row: Pick<EvolutionPostRow, 'blogId' | 'network'>): string {
  return `${row.blogId}|${row.network}`;
}

/**
 * Applies the retention bounds and records, per trimmed brand/channel, the oldest instant still
 * retained, so a ranking over an older window is reported as incomplete instead of silently short.
 */
function trimPostRows(workspace: BeeloftDatabase): void {
  const buckets = new Map<string, EvolutionPostRow[]>();
  for (const row of workspace.topPosts) {
    const key = bucketKey(row);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const trimmed = new Set<string>();
  let total = 0;
  for (const [key, list] of buckets) {
    list.sort((a, b) => postInstant(b).localeCompare(postInstant(a)));
    if (list.length > POST_ROWS_PER_CHANNEL) {
      list.length = POST_ROWS_PER_CHANNEL;
      trimmed.add(key);
    }
    total += list.length;
  }
  while (total > POST_ROWS_WORKSPACE_CEILING) {
    let largestKey: string | null = null;
    let largest = POST_ROWS_CHANNEL_FLOOR;
    for (const [key, list] of buckets) {
      if (list.length > largest) {
        largest = list.length;
        largestKey = key;
      }
    }
    if (!largestKey) break;
    buckets.get(largestKey)!.pop();
    trimmed.add(largestKey);
    total -= 1;
  }
  for (const key of trimmed) {
    const list = buckets.get(key)!;
    const oldest = list[list.length - 1];
    if (!oldest) continue;
    const state = getPostInventoryState(workspace, oldest.blogId, oldest.network, true)!;
    const retainedFrom = postInstant(oldest);
    if (!state.retainedFrom || retainedFrom > state.retainedFrom) state.retainedFrom = retainedFrom;
  }
  workspace.topPosts = Array.from(buckets.values())
    .flat()
    .sort((a, b) => postInstant(b).localeCompare(postInstant(a)));
}

/**
 * Merges two observations of the same post. An imported observation replaces an unmeasured
 * receipt (keeping the planner link); an unmeasured receipt never replaces measurements that
 * were already imported.
 */
export function mergePostRowPair(prev: EvolutionPostRow, incoming: EvolutionPostRow): EvolutionPostRow {
  const carried = {
    plannerPostId: incoming.plannerPostId ?? prev.plannerPostId,
    accountId: incoming.accountId ?? prev.accountId,
    providerPostId: incoming.providerPostId ?? prev.providerPostId,
    telegramChatId: incoming.telegramChatId ?? prev.telegramChatId,
    publishedTime: incoming.publishedTime ?? prev.publishedTime
  };
  const priorMeasured = !isUnmeasuredReceipt(prev);
  const incomingMeasured = !isUnmeasuredReceipt(incoming);
  const base = priorMeasured && (!incomingMeasured || (prev.observedAt ?? '') > (incoming.observedAt ?? ''))
    ? prev
    : incoming;
  const merged: EvolutionPostRow = { ...base };
  if(prev.checkpoints || incoming.checkpoints) {
    merged.checkpoints = {...prev.checkpoints};
    for (const key of ['24h','7d'] as const) {
      const candidate=incoming.checkpoints?.[key];
      const old=merged.checkpoints[key];
      if(candidate && (!old || candidate.observedAt<old.observedAt)) merged.checkpoints[key]=candidate;
    }
  }
  for (const [field, value] of Object.entries(carried)) {
    if (value !== undefined) (merged as unknown as Record<string, unknown>)[field] = value;
  }
  return merged;
}

const PREMERGED_INVENTORY = new WeakSet<EvolutionPostRow[]>();

/**
 * Pre-merges `workspace.topPosts` and `post_inventory` rows once for a read-only request so
 * downstream calls (`computeCanonicalBrandMetrics`, `selectPostsPublishedInWindow`,
 * `countPublicationsInRange`, `buildBrandCommandCenter`) reuse the sorted list in O(1).
 */
export function premergePostInventory(
  workspaceRows: EvolutionPostRow[],
  tableRows?: EvolutionPostRow[] | null
): EvolutionPostRow[] {
  const merged = mergePostInventoryRows(workspaceRows, tableRows);
  const snapshot = merged === workspaceRows ? merged.slice() : merged;
  for (const net of (tableRows && incompleteReads.get(tableRows)) ?? []) markInventoryIncomplete(snapshot, net);
  const depth = tableRows && tableDepth.get(tableRows);
  if (depth) tableDepth.set(snapshot, depth);
  PREMERGED_INVENTORY.add(snapshot);
  return snapshot;
}

function mergePostInventoryRowsUnsorted(
  workspaceRows: EvolutionPostRow[],
  tableRows?: EvolutionPostRow[] | null
): EvolutionPostRow[] {
  if (!tableRows || tableRows.length === 0) return workspaceRows;
  if (PREMERGED_INVENTORY.has(tableRows)) return tableRows;
  const byKey = new Map<string, EvolutionPostRow>();
  const keyOf = (row: EvolutionPostRow) => `${row.blogId}|${row.network}|${postInventoryKeyOf(row)}`;
  for (const row of tableRows) {
    const k = keyOf(row);
    const prev = byKey.get(k);
    byKey.set(k, prev ? mergePostRowPair(prev, row) : row);
  }
  for (const row of workspaceRows) {
    const k = keyOf(row);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, row);
      continue;
    }
    const prevUnmeasured = isUnmeasuredReceipt(prev);
    const wsUnmeasured = isUnmeasuredReceipt(row);
    if (prevUnmeasured && !wsUnmeasured) {
      byKey.set(k, mergePostRowPair(prev, row));
    } else if (!prevUnmeasured && wsUnmeasured) {
      byKey.set(k, mergePostRowPair(row, prev));
    } else if ((prev.observedAt ?? '') > (row.observedAt ?? '')) {
      byKey.set(k, mergePostRowPair(row, prev));
    } else {
      byKey.set(k, mergePostRowPair(prev, row));
    }
  }
  return Array.from(byKey.values());
}

/**
 * Combines workspace JSON mirror rows and dedicated `post_inventory` table rows into one
 * deduplicated list (newest first). Measured rows win over unmeasured receipts; when both sides
 * are measured (or both unmeasured), the fresher `observedAt` wins, with `workspaceRows` winning
 * ties so in-memory edits saved directly to the workspace stay visible.
 */
export function mergePostInventoryRows(
  workspaceRows: EvolutionPostRow[],
  tableRows?: EvolutionPostRow[] | null
): EvolutionPostRow[] {
  if (!tableRows || tableRows.length === 0) return workspaceRows;
  if (PREMERGED_INVENTORY.has(tableRows)) return tableRows;
  const keyed = mergePostInventoryRowsUnsorted(workspaceRows, tableRows).map((row) => ({
    row,
    instant: postInstant(row)
  }));
  keyed.sort((a, b) => (b.instant > a.instant ? 1 : b.instant < a.instant ? -1 : 0));
  return keyed.map((entry) => entry.row);
}

/**
 * Keyed merge of observed posts into the inventory. An imported observation replaces the earlier
 * row of the same provider post (keeping the planner link); an unmeasured receipt never replaces
 * measurements that were already imported.
 */
export function mergePostRows(workspace: BeeloftDatabase, incoming: EvolutionPostRow[]): void {
  if (incoming.length === 0) return;
  const rows = workspace.topPosts;
  for (const row of incoming) {
    const idx = findExistingIndex(rows, row);
    if (idx < 0) {
      rows.push(row);
      continue;
    }
    rows[idx] = mergePostRowPair(rows[idx], row);
  }
  trimPostRows(workspace);
}

/** Stamps identity on rows a connector just observed, then merges them. */
export function storeObservedPosts(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey,
  rows: EvolutionPostRow[]
): void {
  mergePostRows(workspace, normalizeObservedPostRows(brand, network, rows));
}

/**
 * Records the successful channel deliveries of one planner post. Each delivery is one inventory
 * row carrying the provider's post ID from the receipt, so a later import of the same post merges
 * into it instead of creating a second row.
 */
export function recordPublishedDeliveries(
  workspace: BeeloftDatabase,
  params: {
    blogId: number;
    plannerPostId: string;
    /** Row id stem; `-<network>` is appended (kept compatible with rows written before). */
    rowIdStem: string;
    text: string;
    media: Array<{ type: string }>;
    deliveries: PostDeliveryResult[];
    fallbackIso: string;
  }
): EvolutionPostRow[] {
  const published = params.deliveries.filter((d) => d.status === 'PUBLISHED');
  if (published.length === 0) return [];
  const brand = workspace.brands.find((b) => b.blogId === params.blogId);
  const observedAt = new Date().toISOString();
  const rows = published.map((dest) => {
    const publishedTime = dest.attemptedAt && Number.isFinite(Date.parse(dest.attemptedAt)) ? dest.attemptedAt : params.fallbackIso;
    const accountId = dest.accountId || connectedAccountKey(brand, dest.network);
    const row = buildUnmeasuredPostRow(
      {
        id: `${params.rowIdStem}-${dest.network}`,
        blogId: params.blogId,
        network: dest.network,
        title: params.text.slice(0, 90),
        publishedAt: publishedTime.slice(0, 10),
        format: params.media.length > 0 ? params.media[0].type : 'Post'
      },
      observedAt
    );
    row.publishedTime = publishedTime;
    row.plannerPostId = params.plannerPostId;
    if (dest.providerPostId) row.providerPostId = String(dest.providerPostId);
    if (dest.telegramChatId) row.telegramChatId = dest.telegramChatId;
    if (accountId) row.accountId = accountId;
    return row;
  });
  mergePostRows(workspace, rows);
  return rows;
}

export function getPostInventoryState(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  create = false
): PostInventoryState | undefined {
  if (!create) return workspace.metricSnapshots?.[String(blogId)]?.[network]?.postInventory;
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (!snap.postInventory) {
    snap.postInventory = { coveredFrom: null, newestSeen: null, cursor: null, complete: false, updatedAt: new Date().toISOString() };
  }
  return snap.postInventory;
}

export interface InventoryPage<T> {
  items: T[];
  /** Opaque continuation for the next (older) page; null when the provider has no further page. */
  next: string | null;
}

function minIso(values: Array<string | undefined>): string | null {
  let out: string | null = null;
  for (const v of values) {
    if (!v || !Number.isFinite(Date.parse(v))) continue;
    const iso = new Date(v).toISOString();
    if (out === null || iso < out) out = iso;
  }
  return out;
}

function maxIso(values: Array<string | undefined>): string | null {
  let out: string | null = null;
  for (const v of values) {
    if (!v || !Number.isFinite(Date.parse(v))) continue;
    const iso = new Date(v).toISOString();
    if (out === null || iso > out) out = iso;
  }
  return out;
}

/** Ephemeral 24h Stories come from a separate endpoint and must never consume the feed post cap. */
export function isEphemeralStoryRow(row: Pick<EvolutionPostRow, 'contentKind' | 'format'>): boolean {
  if (row.contentKind === 'story') return true;
  const fmt = String(row.format || '').trim().toLowerCase();
  return fmt === 'story' || fmt === 'stories';
}

/**
 * Continues a provider's post list beyond its newest page, in bounded steps across syncs.
 *
 * The state carries the continuation cursor and the oldest instant covered without a gap. Each sync
 * reads the newest page (done by the caller), then at most POST_INVENTORY_BACKFILL_PAGES older
 * pages, until the list is exhausted, the lookback boundary is reached or the channel's retention
 * is full. If more than one page of new posts appeared since the previous sync the walk restarts
 * from the newest page, so coverage never claims a range that has a hole in it.
 */
export async function continuePostInventory<T>(params: {
  workspace: BeeloftDatabase;
  blogId: number;
  network: NetworkKey;
  nowIso: string;
  firstPage: InventoryPage<T>;
  fetchPage: (cursor: string) => Promise<InventoryPage<T> | null>;
  timeOf: (item: T) => string | undefined;
  idOf: (item: T) => string | undefined;
  extraPosts?: EvolutionPostRow[];
  maxRows?: number;
  /** When true, restarts walking from firstPage.next to heal mid-history gaps and upgrade legacy rows. */
  forceRestart?: boolean;
  /** Overrides default POST_INVENTORY_BACKFILL_PAGES continuation page budget for this sync. */
  maxBackfillPages?: number;
}): Promise<T[]> {
  const { workspace, blogId, network, nowIso, firstPage } = params;
  const state = getPostInventoryState(workspace, blogId, network, true)!;
  const firstTimes = firstPage.items.map(params.timeOf);
  const oldestFirst = minIso(firstTimes);
  const newestFirst = maxIso(firstTimes);

  const hadCoverage = state.complete || state.coveredFrom !== null;
  const contiguous =
    !params.forceRestart &&
    hadCoverage &&
    (firstPage.next === null ||
      oldestFirst === null ||
      (state.newestSeen !== null && oldestFirst <= state.newestSeen));

  const restartFromFirstPage = () => {
    state.coveredFrom = oldestFirst;
    state.cursor = firstPage.next;
    state.complete = firstPage.next === null;
  };

  if (firstPage.next === null) {
    // The newest page is the whole list.
    state.coveredFrom = oldestFirst;
    state.cursor = null;
    state.complete = true;
  } else if (!contiguous) {
    restartFromFirstPage();
  } else if (!state.complete && !state.cursor) {
    // Coverage is known but its continuation was lost: resume from the newest page.
    restartFromFirstPage();
  }
  if (newestFirst && (!state.newestSeen || newestFirst > state.newestSeen)) state.newestSeen = newestFirst;

  const boundary = new Date(Date.parse(nowIso) - POST_INVENTORY_LOOKBACK_DAYS * 86400000).toISOString();
  const maxRows = params.maxRows ?? POST_INVENTORY_TABLE_CAP;
  const pageLimit = Math.max(1, params.maxBackfillPages ?? POST_INVENTORY_BACKFILL_PAGES);
  // Distinct non-story posts already known for this channel (workspace mirror, dedicated table, and newest page).
  const known = new Set<string>();
  for (const row of workspace.topPosts) {
    if (row.blogId === blogId && row.network === network && !isEphemeralStoryRow(row)) {
      known.add(providerPostIdOf(row) ?? row.id);
    }
  }
  for (const row of params.extraPosts ?? []) {
    if (row.blogId === blogId && row.network === network && !isEphemeralStoryRow(row)) {
      known.add(providerPostIdOf(row) ?? row.id);
    }
  }
  for (const item of firstPage.items) {
    const id = params.idOf(item);
    if (id) known.add(id);
  }
  const older: T[] = [];
  let pages = 0;
  while (
    pages < pageLimit &&
    !state.complete &&
    state.cursor &&
    (state.coveredFrom === null || state.coveredFrom > boundary) &&
    (params.forceRestart ? true : known.size < maxRows)
  ) {
    pages += 1;
    const cursorUsed = state.cursor;
    const page = await params.fetchPage(cursorUsed).catch(() => null);
    if (!page) {
      // A stored continuation can expire. Fall back to the newest page's continuation; coverage is
      // reduced to what that page proves and the walk resumes on the next sync.
      if (cursorUsed !== firstPage.next) restartFromFirstPage();
      break;
    }
    older.push(...page.items);
    for (const item of page.items) {
      const id = params.idOf(item);
      if (id) known.add(id);
    }
    const oldest = minIso(page.items.map(params.timeOf));
    if (oldest && (state.coveredFrom === null || oldest < state.coveredFrom)) state.coveredFrom = oldest;
    state.cursor = page.next;
    if (page.next === null) state.complete = true;
  }
  state.updatedAt = nowIso;
  // Stable IDs: an item is returned once, and never when the newest page already carries it.
  const seen = new Set(firstPage.items.map(params.idOf).filter((id): id is string => Boolean(id)));
  return older.filter((item) => {
    const id = params.idOf(item);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Stored posts of a channel inside the lookback that the current sync did not fetch and whose
 * per-post insights were never read. They compete for the same bounded insights budget, so a post
 * found on a continuation page is still measured on a later sync.
 */
export function storedPostsAwaitingInsights(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  fetchedProviderIds: Set<string>,
  insightSource: string,
  nowIso: string,
  rowIdPrefix: string,
  extraPosts?: EvolutionPostRow[]
): Array<{ id: string; rowId: string }> {
  const boundary = new Date(Date.parse(nowIso) - POST_INVENTORY_LOOKBACK_DAYS * 86400000).toISOString();
  const out: Array<{ id: string; rowId: string }> = [];
  const allRows = mergePostInventoryRows(workspace.topPosts, extraPosts);
  for (const row of allRows) {
    if (row.blogId !== blogId || row.network !== network) continue;
    if (row.metricsSource === insightSource && !dueCheckpoint(row, Date.parse(nowIso))) continue;
    const pid = providerPostIdOf(row);
    if (!pid || fetchedProviderIds.has(pid)) continue;
    if (postInstant(row) < boundary) continue;
    out.push({ id: pid, rowId: `${rowIdPrefix}${pid}` });
  }
  return out;
}

/** Writes freshly read per-post insights onto a stored row that this sync did not re-list. */
export function applyStoredPostInsights(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  providerPostId: string,
  patch: Partial<
    Pick<
      EvolutionPostRow,
      | 'reach'
      | 'impressions'
      | 'impressionsUnit'
      | 'interactions'
      | 'saved'
      | 'shares'
      | 'avgWatchTimeSec'
      | 'totalWatchTimeSec'
      | 'retentionPct'
    >
  >,
  insightSource: string,
  nowIso: string,
  extraPosts?: EvolutionPostRow[]
): EvolutionPostRow | null {
  const row = workspace.topPosts.find(
    (r) => r.blogId === blogId && r.network === network && providerPostIdOf(r) === providerPostId
  );
  if (row) {
    Object.assign(row, patch, { metricsSource: insightSource, observedAt: nowIso });
    Object.assign(row,checkpoint(row));
    return row;
  }
  const tableRow = extraPosts?.find(
    (r) => r.blogId === blogId && r.network === network && providerPostIdOf(r) === providerPostId
  );
  if (!tableRow) return null;
  return checkpoint({ ...tableRow, ...patch, metricsSource: insightSource, observedAt: nowIso });
}

/** Continuation of a Meta-style `paging` object, reduced to its pagination parameters (no token). */
export function metaPagingCursor(paging: { next?: string; cursors?: { after?: string } } | undefined): string | null {
  const next = paging?.next?.trim();
  if (!next) return null;
  const out = new URLSearchParams();
  try {
    const url = new URL(next);
    for (const key of ['after', 'until', '__paging_token']) {
      const value = url.searchParams.get(key);
      if (value) out.set(key, value);
    }
  } catch {
    // fall through to the cursor object
  }
  if (!out.has('after') && !out.has('until') && paging?.cursors?.after) out.set('after', paging.cursors.after);
  const serialized = out.toString();
  return serialized || null;
}

export interface PostInventoryCoverage {
  network: NetworkKey;
  /**
   * complete = the provider's list was read back to (before) the window start;
   * partial = it was read only back to `coveredFrom`; unknown = not read with depth tracking yet.
   */
  status: 'complete' | 'partial' | 'unknown';
  /** First brand-local day whose posts are all in the inventory (null when unknown or exhaustive). */
  coveredFrom: string | null;
}

export function describePostInventoryCoverage(
  workspace: BeeloftDatabase,
  brand: Brand,
  networks: NetworkKey[],
  dateFrom: string,
  extraPosts?: EvolutionPostRow[],
  accountId?: string
): PostInventoryCoverage[] {
  const out: PostInventoryCoverage[] = [];
  for (const network of networks) {
    if (!POST_INVENTORY_NETWORKS.includes(network)) continue;
    if (!brand.connections[network]?.connected) continue;
    if (extraPosts && incompleteReads.get(extraPosts)?.has(network)) {
      out.push({ network, status: 'partial', coveredFrom: null });
      continue;
    }
    // Sync cursors describe only the live account, never an earlier account's inventory.
    if (accountId && accountId !== connectedAccountKey(brand, network)) {
      out.push({ network, status: 'unknown', coveredFrom: null });
      continue;
    }
    const state = getPostInventoryState(workspace, brand.blogId, network);
    if (!state || (!state.complete && state.coveredFrom === null)) {
      out.push({ network, status: 'unknown', coveredFrom: null });
      continue;
    }
    // A day counts as covered only when the list was read back to before that day began.
    const bounds: string[] = [];
    if (!state.complete && state.coveredFrom) bounds.push(state.coveredFrom);
    if (state.retainedFrom) {
      // Dedicated post_inventory rows survive workspace JSON trimming; only enforce retainedFrom
      // when the dedicated table does not hold rows beyond the trimmed workspace slice.
      const retainedFrom = state.retainedFrom;
      const active = accountId ?? connectedAccountKey(brand, network);
      const matches = (row: { network: NetworkKey; accountId?: string | null }) =>
        row.network === network && (!active || !row.accountId || row.accountId === active);
      const inScope = (row: EvolutionPostRow) => row.blogId === brand.blogId && matches(row);
      const depth = extraPosts && tableDepth.get(extraPosts)?.filter(matches);
      const rows = depth ? [] : (extraPosts ?? []).filter(inScope);
      const tableCount = depth?.reduce((sum, entry) => sum + entry.count, 0) ?? rows.length;
      const hasOlder = depth?.some(entry => entry.oldest < retainedFrom) ?? rows.some(row => postInstant(row) < retainedFrom);
      if (!hasOlder && tableCount <= workspace.topPosts.filter(inScope).length) bounds.push(retainedFrom);
    }
    if (bounds.length === 0) {
      out.push({ network, status: 'complete', coveredFrom: null });
      continue;
    }
    const oldestCovered = bounds.sort().at(-1)!;
    const partialDay = localDateOf(Date.parse(oldestCovered), brand.timezone);
    const firstFullDay = new Date(Date.parse(`${partialDay}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
    out.push({
      network,
      status: firstFullDay <= dateFrom ? 'complete' : 'partial',
      coveredFrom: firstFullDay
    });
  }
  return out;
}

/** One sentence for the report when the ranking cannot yet cover the whole window; null otherwise. */
export function postInventoryNotice(brand: Brand, coverage: PostInventoryCoverage[]): string | null {
  const label = (network: NetworkKey) => brand.connections[network]?.label ?? network;
  const partial = coverage.filter((c) => c.status === 'partial');
  const unknown = coverage.filter((c) => c.status === 'unknown');
  if (partial.length === 0 && unknown.length === 0) return null;
  const parts: string[] = [];
  if (partial.length > 0) {
    parts.push(
      `${partial.map((c) => c.coveredFrom ? `${label(c.network)} posts are imported from ${c.coveredFrom} onward` : `${label(c.network)} has unreadable post records`).join('; ')}; ` +
        'earlier posts of this period are not ranked yet'
    );
  }
  if (unknown.length > 0) {
    parts.push(
      `the post history depth of ${unknown.map((c) => label(c.network)).join(', ')} is not established yet (it is read on the next syncs)`
    );
  }
  return `Post ranking is incomplete for this period: ${parts.join('; ')}.`;
}

/**
 * Inventory rows of a brand (optionally one channel) published inside the brand-local window.
 * Returned copies carry the brand-local publication day in `publishedAt`.
 */
export function selectPostsPublishedInWindow(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey | null,
  dateFrom: string,
  dateTo: string,
  extraPosts?: EvolutionPostRow[],
  accountId?: string
): EvolutionPostRow[] {
  const out: EvolutionPostRow[] = [];
  const rows = mergePostInventoryRows(workspace.topPosts, extraPosts);
  const singleAccountId = network ? (accountId ?? connectedAccountKey(brand, network)) : undefined;
  for (const row of rows) {
    if (row.blogId !== brand.blogId) continue;
    if (network && row.network !== network) continue;
    const expectedAccount = network ? singleAccountId : connectedAccountKey(brand, row.network);
    if (accountId && network) {
      if ((row.accountId ?? connectedAccountKey(brand, network) ?? UNATTRIBUTED_ACCOUNT) !== accountId) continue;
    } else if (!sameAccount(row.accountId, expectedAccount)) continue;
    const day = postLocalDate(row, brand.timezone);
    if (day < dateFrom || day > dateTo) continue;
    out.push({ ...row, publishedAt: day });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Publication counts
// ---------------------------------------------------------------------------------------------

export interface PublicationCounts {
  /** Distinct posts published on connected channels: planner deliveries merged with imported posts. */
  publications: number;
  /** Planner posts with at least one successful delivery in the window (trashed posts included). */
  plannerPosts: number;
  /** Successful planner channel deliveries in the window (one planner post can have several). */
  plannerDeliveries: number;
  /** Publications known only from the provider inventory (published outside the planner). */
  importedOnly: number;
}

/**
 * Counts publications of a brand in a brand-local window from immutable facts: successful delivery
 * receipts (on live, trashed and revision planner records alike) merged, by provider post ID, with
 * the dated provider inventory. Moving a planner item between local collections changes nothing.
 */
export function countPublicationsInRange(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string,
  timeZone?: string | null,
  extraPosts?: EvolutionPostRow[]
): PublicationCounts {
  const inRange = (day: string) => day >= dateFrom && day <= dateTo;
  // alias -> canonical publication key
  const alias = new Map<string, string>();
  const canonicals = new Set<string>();
  const resolve = (candidates: string[]): { key: string; isNew: boolean } => {
    for (const c of candidates) {
      const hit = alias.get(c);
      if (hit) {
        for (const other of candidates) alias.set(other, hit);
        return { key: hit, isNew: false };
      }
    }
    const key = candidates[0];
    for (const c of candidates) alias.set(c, key);
    canonicals.add(key);
    return { key, isNew: true };
  };

  let plannerPosts = 0;
  let plannerDeliveries = 0;
  const records = [...(workspace.plannerPosts ?? []), ...(workspace.deletedPosts ?? [])];
  const knownPlannerIds = new Set<string>();
  const receiptOwned = new Set<string>();
  for (const p of records) {
    if (p.blogId !== blogId) continue;
    knownPlannerIds.add(p.id);
    for (const r of Array.isArray(p.deliveryResults) ? p.deliveryResults : []) {
      if (r.status !== 'PUBLISHED') continue;
      receiptOwned.add(`${r.network}|planner:${p.id}`);
      if (r.providerPostId) receiptOwned.add(`${r.network}|pid:${r.providerPostId}`);
    }
    if (p.status === 'PUBLISHED' && !(Array.isArray(p.deliveryResults) && p.deliveryResults.length > 0)) {
      for (const net of p.networks) receiptOwned.add(`${net}|planner:${p.id}`);
    }
    let contributed = false;
    const receipts = Array.isArray(p.deliveryResults) ? p.deliveryResults : [];
    if (receipts.length > 0) {
      for (const r of receipts) {
        if (r.status !== 'PUBLISHED') continue;
        if (!inRange(brandDayOfTimestamp(r.attemptedAt, timeZone))) continue;
        const candidates = [
          ...(r.providerPostId ? [`${r.network}|pid:${r.providerPostId}`] : []),
          `${r.network}|at:${r.attemptedAt}`,
          `${r.network}|planner:${p.id}`
        ];
        if (resolve(candidates).isNew) {
          plannerDeliveries += 1;
          contributed = true;
        }
      }
    } else if (p.status === 'PUBLISHED' && inRange(brandDayOfTimestamp(p.scheduledAt, timeZone))) {
      // Published before receipts were recorded: one delivery per targeted channel.
      const nets = p.networks.length > 0 ? p.networks : (['unknown'] as unknown as NetworkKey[]);
      for (const net of nets) {
        if (resolve([`${net}|planner:${p.id}`]).isNew) {
          plannerDeliveries += 1;
          contributed = true;
        }
      }
    }
    if (contributed) plannerPosts += 1;
  }

  // Rows written by a planner delivery: the receipt is the authority for their date, so a row that
  // belongs to any recorded receipt (in or out of this window) is never counted a second time.
  const plannerIdsOfRow = (row: EvolutionPostRow): string[] => {
    const ids = row.plannerPostId ? [row.plannerPostId] : [];
    if (row.id.startsWith('tp-')) {
      for (const id of knownPlannerIds) {
        if (ids.includes(id)) continue;
        if (row.id.startsWith(`tp-${id}-`) && row.id.endsWith(`-${row.network}`)) ids.push(id);
      }
    }
    return ids;
  };

  let importedOnly = 0;
  for (const row of mergePostInventoryRowsUnsorted(workspace.topPosts ?? [], extraPosts)) {
    if (row.blogId !== blogId) continue;
    const pid = providerPostIdOf(row);
    const receiptKeys = [
      ...(pid ? [`${row.network}|pid:${pid}`] : []),
      ...plannerIdsOfRow(row).map((id) => `${row.network}|planner:${id}`)
    ];
    if (receiptKeys.some((key) => receiptOwned.has(key))) continue;
    if (!inRange(postLocalDate(row, timeZone))) continue;
    if (resolve([...receiptKeys, `${row.network}|row:${row.id}`]).isNew) importedOnly += 1;
  }

  return { publications: canonicals.size, plannerPosts, plannerDeliveries, importedOnly };
}
