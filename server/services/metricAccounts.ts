import type { BeeloftDatabase, Brand, DailyMetricPoint, MetricAccountRecord, NetworkKey } from '../types.js';

/**
 * Daily observations belong to the provider account that produced them, not to whichever account
 * happens to be connected today. Rows are keyed by brand, network, provider account and date.
 *
 * - A row carries `accountId` once it has been attributed.
 * - Rows written before attribution existed carry none. While their network is still connected they
 *   are unambiguous and are read (and, on the next write, stamped) as the connected account. When the
 *   account metadata is already gone (disconnected before this change) they are ambiguous and are
 *   kept under UNATTRIBUTED_ACCOUNT: still reported for their dates, never merged into a later account.
 * - Website rows come from the first-party tracker of the brand itself and have no provider account.
 */
export const UNATTRIBUTED_ACCOUNT = 'unattributed';

export function connectedAccountKey(brand: Brand | undefined, network: NetworkKey): string | undefined {
  if (!brand || network === 'web') return undefined;
  const conn = brand.connections[network];
  if (!conn?.connected) return undefined;
  const id = typeof conn.accountId === 'string' ? conn.accountId.trim() : '';
  return id || undefined;
}

export function currentAccountKey(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey
): string | undefined {
  return connectedAccountKey(
    workspace.brands.find((b) => b.blogId === blogId),
    network
  );
}

/** The account a stored row belongs to, given the account connected right now (if any). */
export function rowAccountKey(row: DailyMetricPoint, currentKey: string | undefined, network: NetworkKey): string {
  if (network === 'web') return '';
  return row.accountId ?? currentKey ?? UNATTRIBUTED_ACCOUNT;
}

function accountList(workspace: BeeloftDatabase, blogId: number, network: NetworkKey): MetricAccountRecord[] {
  if (!workspace.metricAccounts) workspace.metricAccounts = {};
  const blogKey = String(blogId);
  if (!workspace.metricAccounts[blogKey]) workspace.metricAccounts[blogKey] = {};
  if (!workspace.metricAccounts[blogKey][network]) workspace.metricAccounts[blogKey][network] = [];
  return workspace.metricAccounts[blogKey][network];
}

export function listMetricAccounts(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey
): MetricAccountRecord[] {
  return workspace.metricAccounts?.[String(blogId)]?.[network] ?? [];
}

function stampUnattributedRows(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  accountKey: string
): void {
  for (const row of workspace.metricsSeries[String(blogId)]?.[network] ?? []) {
    if (row.accountId === undefined) row.accountId = accountKey;
  }
}

/**
 * Call before a connection's account metadata is replaced by a (re)connect. Rows that are still
 * unattributed are fixed to the account that produced them, so the incoming account can neither
 * inherit nor overwrite them. Counter baselines of a different account are dropped: a change
 * between two accounts' counters is not a measurement.
 */
export function beginMetricAccount(
  workspace: BeeloftDatabase,
  brand: Brand,
  network: NetworkKey,
  nextAccountId: string | null | undefined,
  nextHandle: string | null | undefined,
  nowIso: string
): void {
  if (network === 'web') return;
  const next = typeof nextAccountId === 'string' ? nextAccountId.trim() : '';
  if (!next) return;
  const conn = brand.connections[network];
  const prev = typeof conn?.accountId === 'string' ? conn.accountId.trim() : '';
  const list = accountList(workspace, brand.blogId, network);

  stampUnattributedRows(workspace, brand.blogId, network, prev || UNATTRIBUTED_ACCOUNT);
  if (prev && prev !== next) {
    resetImportState(brand, network);
    const prevRecord = list.find((a) => a.accountId === prev);
    if (prevRecord) {
      if (!prevRecord.endedAt) prevRecord.endedAt = nowIso;
    } else {
      list.push({ accountId: prev, handle: conn?.accountHandle ?? null, firstSeenAt: nowIso, endedAt: nowIso });
    }
    const snap = workspace.metricSnapshots?.[String(brand.blogId)]?.[network];
    if (snap) {
      snap.objects = {};
      snap.totals = {};
      delete snap.instagramDaily;
      delete snap.coverage;
      delete snap.lastSync;
      delete snap.lastCompleteAt;
      delete snap.failureReason;
      delete snap.audience;
      delete snap.postInventory;
    }
  }
  const record = list.find((a) => a.accountId === next);
  if (record) {
    delete record.endedAt;
    if (nextHandle) record.handle = nextHandle;
  } else {
    list.push({ accountId: next, handle: nextHandle ?? null, firstSeenAt: nowIso });
  }
}

/**
 * Call before a disconnect clears the account metadata. The stored series stays, attributed to the
 * account that is leaving, so past periods keep reporting exactly what was measured for them.
 */
export function endMetricAccount(workspace: BeeloftDatabase, brand: Brand, network: NetworkKey, nowIso: string): void {
  if (network === 'web') return;
  const conn = brand.connections[network];
  const prev = typeof conn?.accountId === 'string' ? conn.accountId.trim() : '';
  stampUnattributedRows(workspace, brand.blogId, network, prev || UNATTRIBUTED_ACCOUNT);
  const snapshots = workspace.metricSnapshots?.[String(brand.blogId)];
  if (snapshots) delete snapshots[network];
  resetImportState(brand, network);
  if (!prev) return;
  const list = accountList(workspace, brand.blogId, network);
  const record = list.find((a) => a.accountId === prev);
  if (record) {
    record.endedAt = nowIso;
    if (conn?.accountHandle) record.handle = conn.accountHandle;
  } else {
    list.push({ accountId: prev, handle: conn?.accountHandle ?? null, firstSeenAt: nowIso, endedAt: nowIso });
  }
}

function resetImportState(brand: Brand, network: NetworkKey): void {
  if (network === 'metaAds') {
    delete brand.metaAdsStaging;
    delete brand.metaAdsSyncCursor;
    delete brand.metaAdsImport;
  }
  if (network === 'googleAds') delete brand.googleAdsImport;
  if (network === 'tiktokAds') delete brand.tiktokAdsImport;
}
