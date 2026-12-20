import type { FlowContactStateRow, FlowContactTransition, PendingFlowDeliveryRow } from './types.js';

// Both text replies and postbacks must claim the same instance, even across workers.
export function stepKey(state: FlowContactStateRow): string {
  return 'step:' + JSON.stringify([state.senderId, state.postId, state.stage, state.flowRevision, state.updatedAt]);
}

export function contactTransition(row: PendingFlowDeliveryRow, sentAt: string): FlowContactTransition | undefined {
  if (!row.senderId || !row.flowRevision || !row.stepKind) return undefined;
  const opening = row.stepKind === 'opening';
  const keyword = opening ? 'SEND' : row.stepKind === 'follow_verify' ? 'VERIFY' : 'DONE';
  const instance = row.structuredPayload?.quickReplies?.[0]?.payload.split(':')[4] ??
    row.dmPayload.match(/Reply DONE ([0-9a-f]{12}) once you have followed\.$/)?.[1];
  const state: FlowContactStateRow = {
    blogId: row.blogId,
    network: row.network,
    senderId: row.senderId,
    flowId: row.flowId,
    stage: opening ? 'awaiting_opening_reply' : 'awaiting_follow_confirm',
    flowRevision: row.flowRevision,
    postId: row.postId ?? null,
    fallbackKeyword: instance ? keyword + ' ' + instance : keyword,
    // Order initial offers by trigger time. A slow provider response must not make an old offer newer.
    updatedAt: row.createdAt,
    expiresAt: new Date(Date.parse(sentAt) + 86400000).toISOString()
  };
  return {
    state,
    clear: row.stepKind === 'main',
    expectedKey: row.dedupeKey?.startsWith('step:') ? row.dedupeKey : null
  };
}
