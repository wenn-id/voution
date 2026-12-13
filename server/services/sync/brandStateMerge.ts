import { beginMetricAccount } from '../metricAccounts.js';
import type { BeeloftDatabase, NetworkKey } from '../../types.js';
import { upsertTopPosts } from '../socialTransport.js';

/**
 * Merges ONLY synced channel state for `(blogId, touchedNetworks)` from an isolated scratch
 * workspace into the authoritative target workspace inside an atomic user mutation, so concurrent
 * Planner, Inbox, and Settings edits are never overwritten.
 */
export function mergeSyncedBrandState(
  targetWorkspace: BeeloftDatabase,
  syncedWorkspace: BeeloftDatabase,
  blogId: number,
  touchedNetworks: NetworkKey[],
  originalCampaigns?: BeeloftDatabase['adCampaigns']
): void {
  const touched = new Set<NetworkKey>(touchedNetworks);
  if (touched.size === 0) return;

  const targetBrand = targetWorkspace.brands.find((b) => b.blogId === blogId && !b.deleted);
  const sourceBrand = syncedWorkspace.brands.find((b) => b.blogId === blogId);
  if (targetBrand && sourceBrand && !sourceBrand.deleted) {
    for (const net of touched) {
      const src = sourceBrand.connections[net];
      const dst = targetBrand.connections[net];
      // A disconnect clears lastSync, so check connection identity before any writes.
      const discovering =
        (net === 'googleAds' && !dst?.accountId) ||
        (net === 'gmb' && !dst?.accountId?.startsWith('locations/') && src?.accountId?.startsWith('locations/')) ||
        (net === 'linkedin' && !dst?.accountId?.startsWith('urn:li:organization:') &&
          src?.accountId?.startsWith('urn:li:organization:'));
      if (!src?.connected || !dst?.connected || src.connectAttemptId !== dst.connectAttemptId ||
          (!discovering && src.accountId !== dst.accountId)) {
        touched.delete(net);
        continue;
      }
      const key = String(blogId);
      const live = targetWorkspace.metricSnapshots?.[key]?.[net]?.lastSync;
      const attempt = syncedWorkspace.metricSnapshots?.[key]?.[net]?.lastSync;
      if (live && attempt && live.at > attempt.at) touched.delete(net);
    }
    // Commit a validated campaign generation together with its marker. An older
    // scratch refresh must never replace a newer success, even on a failed attempt.
    for (const net of ['googleAds', 'tiktokAds'] as const) {
      if (!touched.has(net)) continue;
      const key = String(blogId);
      const attempt = syncedWorkspace.metricSnapshots?.[key]?.[net]?.lastSync;
      const live = targetWorkspace.metricSnapshots?.[key]?.[net]?.lastSync;
      if (!attempt || (live && live.at > attempt.at)) {
        touched.delete(net);
        continue;
      }
      const src = sourceBrand.connections[net];
      const dst = targetBrand.connections[net];
      if (net === 'googleAds' && src.accountId && !dst.accountId) {
        beginMetricAccount(targetWorkspace, targetBrand, net, src.accountId, src.accountHandle, attempt.at);
        dst.accountId = src.accountId;
        dst.accountHandle = src.accountHandle;
        targetBrand.googleAdsLoginCustomerId = sourceBrand.googleAdsLoginCustomerId;
      }
      const marker = sourceBrand[`${net}Import`];
      if (attempt.status !== 'complete' || !marker || marker.completedAt !== attempt.at) {
        targetWorkspace.metricSnapshots ??= {};
        targetWorkspace.metricSnapshots[key] ??= {};
        // Keep the live observations even when the failed request started on an older snapshot.
        const snapshot = targetWorkspace.metricSnapshots[key][net] ?? syncedWorkspace.metricSnapshots![key][net];
        if (snapshot) targetWorkspace.metricSnapshots[key][net] = { ...snapshot, lastSync: attempt, failureReason: syncedWorkspace.metricSnapshots?.[key]?.[net]?.failureReason };
        touched.delete(net);
        continue;
      }
      const generation = syncedWorkspace.adCampaigns.filter(c =>
        c.blogId === blogId && c.platform === net && c.importGeneration === marker.generationId);
      if (generation.length !== marker.campaigns) {
        touched.delete(net);
        continue;
      }
      const ids = new Set(generation.map(c => c.id));
      targetWorkspace.adCampaigns = [...generation, ...targetWorkspace.adCampaigns.filter(c =>
        c.blogId !== blogId || c.platform !== net || !ids.has(c.id))];
      targetBrand[`${net}Import`] = marker;
      if (net === 'googleAds') targetBrand.googleAdsLoginCustomerId = sourceBrand.googleAdsLoginCustomerId;
    }
    if(touched.has('metaAds')){
      targetBrand.metaAdsSyncCursor=sourceBrand.metaAdsSyncCursor;
      targetBrand.metaAdsStaging=sourceBrand.metaAdsStaging;
      if(sourceBrand.metaAdsImport)targetBrand.metaAdsImport=sourceBrand.metaAdsImport;
    }
    for (const net of touched) {
      const srcConn = sourceBrand.connections[net];
      const dstConn = targetBrand.connections[net];
      if (!srcConn || !dstConn) continue;
      dstConn.verified = srcConn.verified;
      dstConn.authMode = srcConn.authMode;
      dstConn.lastSync = srcConn.lastSync;
      if (srcConn.accountHandle) dstConn.accountHandle = srcConn.accountHandle;
      if (srcConn.accountId) dstConn.accountId = srcConn.accountId;
    }
  } else {
    return;
  }

  // Replace metricsSeries rows belonging to (blogId, touchedNetworks) while leaving all other brands/channels untouched.
  const blogKey = String(blogId);
  const srcSeries = syncedWorkspace.metricsSeries?.[blogKey];
  if (srcSeries) {
    targetWorkspace.metricsSeries ??= {};
    targetWorkspace.metricsSeries[blogKey] ??= {};
    for (const net of touched) {
      if (srcSeries[net]) {
        targetWorkspace.metricsSeries[blogKey][net] = srcSeries[net];
      }
    }
  }

  // Merge synced topPosts via upsertTopPosts so concurrent planner receipts stay intact.
  const syncedPosts = syncedWorkspace.topPosts.filter(
    (row) => row.blogId === blogId && touched.has(row.network)
  );
  if (syncedPosts.length > 0) upsertTopPosts(targetWorkspace, syncedPosts);

  // Copy updated metricSnapshots for (blogId, touchedNetworks).
  const srcBrandSnaps = syncedWorkspace.metricSnapshots?.[blogKey];
  if (srcBrandSnaps) {
    targetWorkspace.metricSnapshots ??= {};
    targetWorkspace.metricSnapshots[blogKey] ??= {};
    for (const net of touched) {
      if (srcBrandSnaps[net]) {
        targetWorkspace.metricSnapshots[blogKey][net] = srcBrandSnaps[net];
      }
    }
  }

  // Meta has resumable imports and independent live status and budget edits.
  if (touched.has('metaAds')) {
    const baseline = new Map(originalCampaigns?.filter((c) => c.blogId === blogId).map((c) => [c.id, c]));
    const liveMeta = new Map(targetWorkspace.adCampaigns
      .filter((c) => c.blogId === blogId && c.platform === 'metaAds')
      .map((c) => [c.id, c]));
    targetWorkspace.adCampaigns = targetWorkspace.adCampaigns.filter(
      (c) => !(c.blogId === blogId && c.platform === 'metaAds')
    );
    const syncedAds = syncedWorkspace.adCampaigns.filter(
      (c) => c.blogId === blogId && c.platform === 'metaAds'
    );
    for (const synced of syncedAds) {
      const live = liveMeta.get(synced.id);
      if (!live) {
        targetWorkspace.adCampaigns.push(synced);
        continue;
      }
      liveMeta.delete(synced.id);
      // A failed insights request leaves the scratch copy at its previous observation.
      if (!synced.metricsAsOf || synced.metricsAsOf <= (live.metricsAsOf ?? '')) {
        targetWorkspace.adCampaigns.push(live);
        continue;
      }
      const before = baseline.get(live.id);
      const statusCurrent = synced.statusOpGeneration === live.statusOpGeneration && !live.activeStatusOps?.length &&
        (!originalCampaigns || before?.status === live.status);
      const budgetCurrent = synced.budgetOpGeneration === live.budgetOpGeneration && !live.activeBudgetOps?.length &&
        (!originalCampaigns || before?.dailyBudget === live.dailyBudget);
      targetWorkspace.adCampaigns.push({
        ...synced,
        status: statusCurrent ? synced.status : live.status,
        dailyBudget: budgetCurrent ? synced.dailyBudget : live.dailyBudget,
        statusOpGeneration: live.statusOpGeneration,
        budgetOpGeneration: live.budgetOpGeneration,
        activeStatusOps: live.activeStatusOps,
        activeBudgetOps: live.activeBudgetOps,
        statusOverlapDetected: live.statusOverlapDetected,
        budgetOverlapDetected: live.budgetOverlapDetected
      });
    }
    targetWorkspace.adCampaigns.push(...liveMeta.values());
  }
}
