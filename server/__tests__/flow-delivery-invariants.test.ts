import { describe, expect, it, vi } from 'vitest';
import { contactTransition, stepKey } from '../flowSteps.js';
import { dispatchOutboundSocialReply, processPendingFlowDeliveries } from '../services/socialPublish.js';
import { migrateStoredFlows } from '../storage/flowMigration.js';
import { computeFlowOfferRevision, evaluateInboundFlows, recoverFlowPrompt } from '../services/flowEngine.js';
import { providerPostIdOf } from '../services/postInventory.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { AutomationFlow, PendingFlowDeliveryRow } from '../types.js';
import { buildBrowserTestApp } from './testBrowserApp.js';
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

  it('does not restore erased webhook data, with or without dedupe', async () => {
    const repo = create();
    const result = await repo.enqueueFlowDeliveriesAtomic(
      [opening, { ...opening, deliveryKey: 'no-lock', dedupeKey: null }], { requireLiveBrand: true }
    );
    expect(result.enqueuedKeys).toEqual([]);
    expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', at(20))).toEqual([]);
    expect(await repo.listDueFlowDeliveries(at(500))).toEqual([]);
  });

  it('expires finite holds after an interrupted send without retrying the original', async () => {
    const repo = create();
    await repo.enqueueFlowDeliveries([{ ...opening, cooldownMinutes: 1 }]);
    expect(await repo.claimFlowDelivery('first')).toBe(true);
    await repo.reconcileStaleFlowDeliveries(new Date(Date.now() + 1000).toISOString());
    const later = new Date(Date.now() + 61000).toISOString();
    expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', new Date().toISOString())).toEqual(['flow']);
    expect(await repo.listActiveFlowDedupeKeys(['flow'], 'sender:reel', later)).toEqual([]);
    expect(await repo.listDueFlowDeliveries(later)).toEqual([]);
    expect(await repo.enqueueFlowDeliveries([{ ...opening, deliveryKey: 'next', createdAt: later }])).toBe(1);
  });

  it('recovers a prompt from its exact reply before the receipt and rejects older taps', async () => {
    const repo = create();
    const flow = { id: 'flow', network: 'instagram', status: 'ACTIVE', blogId: 2, triggerType: 'comment',
      dmText: 'Offer', keywords: ['link'], openingDmEnabled: true } as AutomationFlow;
    const revision = computeFlowOfferRevision(flow);
    const payload = 'voution_flow:flow:unlock:' + revision + ':abcdef123456';
    const row = { ...opening, flowRevision: revision, structuredPayload: {
      __voutionDm: 1 as const, text: 'Ready?', quickReplies: [{ title: 'Send', payload }]
    }};
    const earlier = { ...row, deliveryKey: 'slow', dedupeKey: null, createdAt: at(-10), structuredPayload: null };
    await repo.enqueueFlowDeliveries([row, earlier]);
    await repo.claimFlowDelivery(row.deliveryKey);
    const nowMs = Date.now() + 9000;
    await repo.recordFlowDeliverySent({ deliveryKey: earlier.deliveryKey, deliveryDetail: 'late',
      sentAt: new Date(nowMs - 500).toISOString() });
    const input = { blogId: 2, network: 'instagram' as const, eventKind: 'dm_keyword' as const,
      senderId: 'sender', flows: [flow], postbackPayload: payload, text: 'Send', nowMs };
    const states = () => repo.listFlowContactStates(2, 'instagram', 'sender', new Date().toISOString());
    await recoverFlowPrompt(repo, { ...input, postbackPayload: payload.slice(0, -1) + '0' });
    expect(await states()).toEqual([]);
    await recoverFlowPrompt(repo, input);
    const contactStates = await states();
    expect(contactStates[0].expiresAt).toBe(new Date(nowMs + 86400000).toISOString());
    expect((await repo.getFlowDeliveryReceipt(row.deliveryKey))?.sentAt).toBe(new Date(nowMs).toISOString());
    expect(evaluateInboundFlows({ ...input, contactStates }).dmMatches).toHaveLength(1);
    for (const tap of ['voution_flow:flow:unlock', payload.slice(0, -13), payload.slice(0, -1) + '0']) {
      expect(evaluateInboundFlows({ ...input, contactStates, postbackPayload: tap }).dmMatches).toEqual([]);
    }
    expect(evaluateInboundFlows({ ...input, contactStates, postbackPayload: null }).dmMatches).toEqual([]);
    const other = { ...flow, id: 'other' };
    const shared = { ...input, flows: [flow, other], postbackPayload: null,
      contactStates: [...contactStates, { ...contactStates[0], flowId: 'other',
        flowRevision: computeFlowOfferRevision(other), fallbackKeyword: 'SEND 111111111111' }] };
    expect(evaluateInboundFlows(shared).dmMatches).toEqual([]);
    const keyword = { ...flow, id: 'keyword', triggerType: 'dm_keyword' as const,
      commentTrigger: 'withKeywords' as const, keywords: ['SEND'] };
    const legacy = shared.contactStates.map((s) => ({ ...s, fallbackKeyword: 'SEND' }));
    expect(evaluateInboundFlows({ ...shared, contactStates: legacy, flows: [...shared.flows, keyword] })
      .dmMatches.map((m) => m.id)).toEqual(['keyword']);
    expect(evaluateInboundFlows({ ...input, contactStates: legacy, postbackPayload: payload.slice(0, -13) })
      .dmMatches).toHaveLength(1);
    expect(evaluateInboundFlows({ ...shared, text: 'SEND abcdef123456' }).dmMatches.map((m) => m.id)).toEqual(['flow']);
  });

  it('does not revive an older prompt after the replacement was consumed', async () => {
    const repo = create();
    const newer = { ...opening, deliveryKey: 'new', createdAt: at(10), dedupeKey: null };
    await repo.enqueueFlowDeliveries([opening, newer]);
    await repo.recordFlowDeliverySent(receipt(newer, at(20)));
    const state = (await repo.listFlowContactStates(2, 'instagram', 'sender', at(30)))[0];
    const main = { ...newer, deliveryKey: 'main', stepKind: 'main' as const, createdAt: at(40), dedupeKey: stepKey(state) };
    await repo.enqueueFlowDeliveries([main]);
    await repo.recordFlowDeliverySent(receipt(main, at(50)));
    await repo.recordFlowDeliverySent(receipt(opening, at(60)));
    expect(await repo.listFlowContactStates(2, 'instagram', 'sender', at(70))).toEqual([]);
  });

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
      repo, blogId: 2, network, channelType: 'COMMENT', requireReplyReceipt: true, commentId: '123', text: 'Sent'
    });
    await vi.advanceTimersByTimeAsync(10001);
    expect(await reply).toMatchObject({ status: 'FAILED', ambiguous: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
    vi.useRealTimers();
  }
});

it('fences old workers and removes flow data on rollback erasure even if a receipt arrives late', async () => {
  const { db, sqlite } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  await repo.enqueueFlowDeliveries([opening]);
  sqlite.exec(`INSERT INTO brands_index VALUES (2, 1, 'tracking', NULL, 'now');
    UPDATE pending_flow_deliveries SET status = 'SENDING', claimed_at = 'old:fd_123';`);
  expect(sqlite.prepare('SELECT status FROM pending_flow_deliveries').get()).toEqual({ status: 'PENDING' });
  expect(await repo.claimFlowDelivery('first')).toBe(true);
  sqlite.exec('DELETE FROM pending_flow_deliveries; DELETE FROM brands_index');
  await repo.recordFlowDeliverySent(receipt(opening, at(20)));
  for (const table of ['flow_contact_states', 'flow_brand_owners', 'flow_dedupe_records',
    'flow_delivery_extensions', 'flow_delivery_receipts']) {
    expect(sqlite.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  }
  sqlite.close();
});

it.each(['instagram', 'facebook'] as const)('handles stalled %s 4xx bodies and accepts a non-JSON success', async (network) => {
  const repo = new MemoryPlatformRepository();
  await repo.saveOAuthCredential({
    blogId: 2, network, userId: 1, accountId: '42', accountHandle: 'brand',
    accessToken: 'write-token', refreshToken: null, expiresAt: null, updatedAt: at(0)
  });
  vi.useFakeTimers();
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
      start(controller) {
        init!.signal!.addEventListener('abort', () => controller.error(new Error('timeout')));
      }
    }), { status: 400 }))
    .mockImplementation(async () => new Response('Accepted'));
  try {
    const dm = dispatchOutboundSocialReply({
      repo, blogId: 2, network, channelType: 'DM', recipientId: '123', text: 'Offer', stepKind: 'opening',
      structuredDm: { __voutionDm: 1, text: 'Offer', quickReplies: [{ title: 'Yes', payload: 'ok' }] }
    });
    await vi.advanceTimersByTimeAsync(10001);
    expect(await dm).toMatchObject({ status: 'SENT', deliveredText: expect.stringContaining('Reply SEND') });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const reply = await dispatchOutboundSocialReply({
      repo, blogId: 2, network, channelType: 'COMMENT', commentId: '123', text: 'Sent'
    });
    expect(reply.status).toBe('SENT');
  } finally {
    fetchSpy.mockRestore();
    vi.useRealTimers();
  }
});

it('repairs a restored prompt without confusing the legacy revision with a button instance', async () => {
  const { db, sqlite } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const now = new Date().toISOString();
  const rows = ['coded', 'legacy'].map((id) => ({
    ...opening, deliveryKey: id, flowId: id, createdAt: now, updatedAt: now, flowRevision: 'abcdef123456',
    structuredPayload: { __voutionDm: 1 as const, text: 'Ready?', quickReplies: [{
      title: 'Yes', payload: 'voution_flow:' + id + ':unlock:abcdef123456' + (id === 'coded' ? ':fedcba654321' : '')
    }] }
  }));
  await repo.enqueueFlowDeliveries(rows);
  sqlite.exec("DROP INDEX idx_flow_prompt_order; UPDATE pending_flow_deliveries SET status = 'SENT'");
  const migrated = new D1PlatformRepository(db);
  const restored = await migrated.listFlowContactStates(2, 'instagram', 'sender', now);
  expect(Object.fromEntries(restored.map((s) => [s.flowId, s.fallbackKeyword])))
    .toEqual({ coded: 'SEND fedcba654321', legacy: 'SEND' });
  sqlite.close();
});

it('retries a pre-dispatch state lookup and trusts a recipient receipt over a late transport error', async () => {
  const repo = new MemoryPlatformRepository();
  const app = await buildBrowserTestApp(repo);
  const reg = await app.inject({
    method: 'POST', url: '/api/v2/auth/register',
    payload: { email: 'receipt@voution.test', name: 'Owner', password: 'StrongPassword123!' }
  });
  const userId = Number(reg.json().user.userId);
  const blogId = Number(reg.json().primaryBlogId);
  const user = (await repo.getUserById(userId))!;
  const flow = { id: 'flow', network: 'instagram', status: 'ACTIVE', blogId, triggerType: 'comment',
    dmText: 'Offer', keywords: ['link'], openingDmEnabled: true, executions: [], executionsCount: 0 } as AutomationFlow;
  user.workspace.flows.push(flow);
  await repo.saveUser(user);
  const now = new Date().toISOString();
  const prompt = { ...opening, blogId, userId, createdAt: now, flowRevision: computeFlowOfferRevision(flow) };
  await repo.enqueueFlowDeliveries([prompt]);
  await repo.recordFlowDeliverySent(receipt(prompt, now));
  const state = (await repo.listFlowContactStates(blogId, 'instagram', 'sender', now))[0];
  const main = { ...prompt, stepKind: 'main' as const, deliveryKey: 'main', dedupeKey: stepKey(state) };
  await repo.enqueueFlowDeliveries([main]);
  vi.spyOn(repo, 'listFlowContactStates').mockRejectedValueOnce(new Error('temporary read error'));
  expect(await processPendingFlowDeliveries({ repo })).toMatchObject({ attempted: 0, failed: 1, ambiguous: 0 });
  expect(await repo.listDueFlowDeliveries(new Date(Date.now() + 60000).toISOString()))
    .toMatchObject([{ deliveryKey: 'main', status: 'FAILED' }]);
  const late = { ...prompt, deliveryKey: 'late', dedupeKey: null, commentId: null };
  await repo.enqueueFlowDeliveries([late]);
  await repo.saveOAuthCredential({
    blogId, network: 'instagram', userId, accountId: '42', accountHandle: 'brand',
    accessToken: 'write-token', refreshToken: null, expiresAt: null, updatedAt: now
  });
  const send = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
    await repo.recordFlowDeliverySent(receipt(late, now));
    throw new Error('connection lost');
  });
  try {
    expect(await processPendingFlowDeliveries({ repo, deliveryKeys: ['late'] }))
      .toMatchObject({ delivered: 1, ambiguous: 0, failed: 0 });
    expect(send).toHaveBeenCalledOnce();
    expect((await repo.getFlowDeliveryReceipt('late'))?.inboxRecorded).toBe(true);
  } finally {
    send.mockRestore();
    await app.close();
  }
});
