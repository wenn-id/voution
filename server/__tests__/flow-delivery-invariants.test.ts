import { describe, expect, it, vi } from 'vitest';
import { contactTransition, stepKey } from '../flowSteps.js';
import { dispatchOutboundSocialReply } from '../services/socialPublish.js';
import { migrateStoredFlows } from '../storage/flowMigration.js';
import { evaluateInboundFlows } from '../services/flowEngine.js';
import { providerPostIdOf } from '../services/postInventory.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { AutomationFlow, PendingFlowDeliveryRow } from '../types.js';
import { createSqliteD1Adapter } from './sqliteD1Helper.js';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const opening: PendingFlowDeliveryRow = {
  deliveryKey: 'first', userId: 1, blogId: 2, threadId: 'thread', flowId: 'flow',
  network: 'instagram', senderId: 'sender', commentId: 'comment', contactHandle: '@sender',
  triggerText: 'link', dmPayload: 'Reply SEND', dedupeKey: 'sender:reel', cooldownMinutes: 0,
  flowRevision: 'v1', stepKind: 'opening', postId: 'reel', status: 'PENDING', attempts: 0,
  lastError: null, nextRetryAt: at(300), claimedAt: null, createdAt: at(0), updatedAt: at(0)
};

function receipt(row: PendingFlowDeliveryRow, sentAt: string) {
  return { deliveryKey: row.deliveryKey, sentAt, deliveryDetail: 'sent', transition: contactTransition(row, sentAt) };
}

describe.each(['memory', 'D1'])('%s flow delivery invariants', (driver) => {
  const create = () => driver === 'memory'
    ? new MemoryPlatformRepository()
    : new D1PlatformRepository(createSqliteD1Adapter().db);

  it('keeps the newer offer when an older opening receipt arrives last', async () => {
    const repo = create();
    const newer = { ...opening, deliveryKey: 'new', flowRevision: 'v2', createdAt: at(10), dedupeKey: null };
    await repo.enqueueFlowDeliveries([opening, newer]);
    await repo.recordFlowDeliverySent(receipt(newer, at(20)));
    await repo.recordFlowDeliverySent(receipt(opening, at(300)));
    const states = await repo.listFlowContactStates(2, 'instagram', 'sender', at(301));
    expect(states.map((state) => state.flowRevision)).toEqual(['v2']);
  });

  it('holds pending and retrying deliveries until send, then starts cooldown', async () => {
    const repo = create();
    const first = { ...opening, cooldownMinutes: 1 };
    const second = { ...first, createdAt: at(61), deliveryKey: 'second' };
    await repo.enqueueFlowDeliveries([first]);
    await repo.failFlowDelivery('first', 'temporary', at(320), false);
    expect(await repo.enqueueFlowDeliveries([second])).toBe(0);
    await repo.recordFlowDeliverySent(receipt(first, at(320)));
    expect(await repo.enqueueFlowDeliveries([{ ...second, createdAt: at(379) }])).toBe(0);
    expect(await repo.enqueueFlowDeliveries([{ ...second, createdAt: at(381) }])).toBe(1);
    await repo.failFlowDelivery('second', 'terminal', at(400), true);
    expect(await repo.enqueueFlowDeliveries([{ ...second, deliveryKey: 'third', createdAt: at(401) }])).toBe(1);
  });

  it('restarts only unfinished revisions and consumes each continuation once', async () => {
    const repo = create();
    const states = () => repo.listFlowContactStates(2, 'instagram', 'sender', at(500));
    await repo.enqueueFlowDeliveries([opening]);
    await repo.recordFlowDeliverySent(receipt(opening, at(300)));
    const old = (await states())[0];
    const edited = { ...opening, flowRevision: 'v2', deliveryKey: 'edited', createdAt: at(310) };
    expect(await repo.enqueueFlowDeliveries([edited])).toBe(1);
    await repo.recordFlowDeliverySent(receipt(edited, at(320)));
    const current = (await states())[0];
    expect(current.flowRevision).toBe('v2');
    const main = { ...edited, stepKind: 'main' as const, createdAt: at(330), dedupeKey: stepKey(current), deliveryKey: 'main' };
    expect(await repo.enqueueFlowDeliveries([{ ...main, dedupeKey: stepKey(old) }])).toBe(0);
    expect(await Promise.all(['main', 'other'].map((deliveryKey) =>
      repo.enqueueFlowDeliveries([{ ...main, deliveryKey }])))).toEqual([1, 0]);
    await repo.recordFlowDeliverySent(receipt(main, at(350)));
    await repo.recordFlowDeliverySent(receipt(edited, at(320)));
    expect(await states()).toEqual([]);
    expect(await repo.enqueueFlowDeliveries([{ ...edited, flowRevision: 'v3', deliveryKey: 'completed', createdAt: at(360) }])).toBe(0);
  });
});

it('does not expose a failed local snapshot reservation and persists the retry', async () => {
  const write = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
  const repo = new MemoryPlatformRepository(undefined, write);
  await expect(repo.enqueueFlowDeliveries([opening])).rejects.toThrow('disk full');
  expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', at(1))).toEqual([]);
  expect(await repo.listDueFlowDeliveries(at(400))).toEqual([]);
  await repo.enqueueFlowDeliveries([opening]);
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[1][0].pendingFlowDeliveries).toHaveLength(1);
});

it('scopes spam filtering to the selected Reel and uses the visible guard keywords', () => {
  expect(providerPostIdOf({ id: 'ext-fb-reel-123' })).toBe('123');
  expect(providerPostIdOf({ id: 'ext-fb-reel-123', providerPostId: 'explicit' })).toBe('explicit');
  const flow = { id: 'guard', blogId: 2, network: 'facebook', status: 'ACTIVE', triggerType: 'spam_guard',
    keywords: ['TEST'], spamKeywords: ['OLD'], postScope: 'specific', targetPostIds: ['123'] } as AutomationFlow;
  const match = (postId: string, text: string) => evaluateInboundFlows({
    flows: [flow], blogId: 2, network: 'facebook', eventKind: 'comment', postId, text
  }).spamMatches;
  expect(match('123', 'TEST')).toHaveLength(1);
  expect(match('123', 'OLD')).toHaveLength(0);
  expect(match('456', 'TEST')).toHaveLength(0);
});

it('prunes expired D1 state and delivered text while keeping outstanding reservations', async () => {
  const { db, sqlite } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  const sent = { ...opening, cooldownMinutes: 1, createdAt: old };
  const pending = { ...sent, deliveryKey: 'queued', dedupeKey: 'sender:other', postId: 'other' };
  await repo.enqueueFlowDeliveries([sent, pending]);
  await repo.recordFlowDeliverySent({ ...receipt(sent, old), deliveredText: 'private' });
  await repo.markFlowDeliveryInboxRecorded(sent.deliveryKey);
  await repo.pruneExpiredRecords();
  expect(sqlite.prepare('SELECT delivery_key FROM flow_delivery_extensions').all()).toEqual([{ delivery_key: 'queued' }]);
  expect(sqlite.prepare('SELECT delivery_key FROM flow_dedupe_records').all()).toEqual([{ delivery_key: 'queued' }]);
  expect(sqlite.prepare('SELECT * FROM flow_contact_states').all()).toEqual([]);
  sqlite.close();
});

it('repairs only legacy Facebook targets and preserves configured spam rules on hydration', () => {
  const flows = [
    { network: 'facebook', triggerType: 'spam_guard', keywords: ['INFO'], spamKeywords: ['SCAM'] },
    { network: 'facebook', targetPostIds: ['reel-123', '123', 'reel-custom'] },
    { network: 'instagram', targetPostIds: ['reel-123'] }
  ] as AutomationFlow[];
  migrateStoredFlows(flows);
  expect(flows[0].keywords).toEqual(['SCAM']);
  expect(flows[1].targetPostIds).toEqual(['123', 'reel-custom']);
  expect(flows[2].targetPostIds).toEqual(['reel-123']);
  expect(providerPostIdOf({ id: 'ext-fb-reel-123', providerPostId: 'reel-123' })).toBe('123');
});

it.each(['exhaust', 'cancel', 'bulk', 'cleanup'])('serializes %s with an in-flight enqueue', async (operation) => {
  let release!: () => void;
  let started!: () => void;
  const writing = new Promise<void>((resolve) => { started = resolve; });
  const write = vi.fn().mockResolvedValue(undefined);
  const repo = new MemoryPlatformRepository(undefined, write);
  await repo.enqueueFlowDeliveries([opening]);
  write.mockImplementationOnce(() => new Promise<void>((resolve) => {
    release = resolve;
    started();
  }));
  const enqueue = repo.enqueueFlowDeliveries([{ ...opening, flowId: 'other', deliveryKey: 'other' }]);
  await writing;
  const removal = operation === 'exhaust' ? repo.failFlowDelivery('first', 'failed', at(1), true)
    : operation === 'cancel' ? repo.cancelFlowDelivery('first', 'cancelled')
    : operation === 'bulk' ? repo.cancelPendingFlowDeliveries({ userId: 1, flowId: 'flow', reason: 'paused' })
    : repo.deleteFlowStateForFlow('flow');
  expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', at(2))).toEqual(['flow']);
  release();
  await Promise.all([enqueue, removal]);
  expect(await repo.listActiveFlowDedupeKeys(['flow', 'other'], 'sender:reel', at(2))).toEqual(['other']);
  expect(write.mock.calls.at(-1)[0].flowDedupeRecords).toHaveLength(1);
});

it('retains the delivery and reservation when persisting cancellation fails', async () => {
  const write = vi.fn().mockResolvedValue(undefined);
  const repo = new MemoryPlatformRepository(undefined, write);
  await repo.enqueueFlowDeliveries([opening]);
  write.mockRejectedValueOnce(new Error('disk full'));
  await expect(repo.cancelFlowDelivery('first', 'paused')).rejects.toThrow('disk full');
  expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', at(1))).toEqual(['flow']);
  expect(await repo.listDueFlowDeliveries(at(400))).toHaveLength(1);
});

it.each(['instagram', 'facebook'] as const)('holds an ambiguous %s comment reply on body timeout', async (network) => {
  const repo = new MemoryPlatformRepository();
  await repo.saveOAuthCredential({
    blogId: 2, network, userId: 1, accountId: '42', accountHandle: 'brand',
    accessToken: 'write-token', refreshToken: null, expiresAt: null, updatedAt: at(0)
  });
  vi.useFakeTimers();
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) =>
    new Response(new ReadableStream({
      start(controller) {
        init!.signal!.addEventListener('abort', () => controller.error(new Error('timeout')));
      }
    })));
  try {
    const reply = dispatchOutboundSocialReply({
      repo, blogId: 2, network, channelType: 'COMMENT', commentId: '123', text: 'Sent'
    });
    await vi.advanceTimersByTimeAsync(10001);
    expect(await reply).toMatchObject({ status: 'FAILED', ambiguous: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
    vi.useRealTimers();
  }
});
