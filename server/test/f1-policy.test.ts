import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OneBotDispatcher } from '../src/actions/onebot.ts';
import { SendRateLimiter } from '../src/actions/rate-limit.ts';
import { TextEventConverter } from '../src/inbound/converter.ts';
import { ConfigStore } from '../src/config/store.ts';
import { ContractStore } from '../src/store/contract-store.ts';
import { Intake } from '../src/pipeline/intake.ts';
import { DEBUG_ACTIONS } from '../src/panel/debug-actions.ts';
import { friendRequestFlag } from '../src/message/friend-request.ts';
import { binding, endpoint, fakeNative, memoryStore, message } from './support/onebot/fakes.ts';
import type { GatewayConfig } from '../src/contract/config.ts';
import type { ActionRequest } from '../src/contract/onebot.ts';

const event = { kind: 'message.committed' as const, cursor: '1', createdAt: new Date().toISOString(), data: { messageId: 'fixture_message', threadId: 'wxid_fixture_friend', origin: 'live', direction: 'incoming' } };
function setup(timeout = 100) {
  const memory = memoryStore(), ep = endpoint();
  const config = { features: { groupAdmin: true }, policy: { instanceRateLimitPerMinute: 0 }, endpoints: [ep] } as GatewayConfig;
  let posts = 0;
  const native = fakeNative({ send: async () => ({ id: `fixture_send_${++posts}`, accountId: binding.accountId, state: 'accepted', localMessageId: `fixture_out_${posts}`, serverId: null, destination: 'wxid_fixture_friend', clientId: null, createdAt: '', errorCode: null }) });
  const dispatcher = new OneBotDispatcher({ store: memory.store, binding, native, endpoint: () => ep, panelEndpoint: ep, sendTimeoutMs: timeout, config: () => config });
  const user = memory.store.peer('user', 'wxid_fixture_friend').num;
  const send = (key: string, user_id = user) => dispatcher.invoke({ action: 'send_private_msg', params: { user_id, message: 'fixture', idempotency_key: key } }, { kind: 'endpoint', endpointId: ep.id });
  return { ...memory, ep, config, native, dispatcher, send, user, posts: () => posts };
}

test('A3: conversation overrides are hot, off blocks; on bypasses group/type/private filters', async () => {
  const f = setup(), converter = new TextEventConverter(f.native, f.store, binding);
  const prepared = await converter.prepare(event);
  f.conversations.push({ native: prepared.message!.threadId, forward: 'off', last_inbound_at: null });
  assert.deepEqual(converter.convert(prepared, f.ep), []);
  f.conversations[0].forward = 'on';
  f.ep.policy.inbound.conversationTypes = []; f.ep.policy.inbound.privateEnabled = false;
  assert.equal(converter.convert(prepared, f.ep).length, 1);
  const group = { ...prepared, message: message({ threadId: 'fixture_group@chatroom' }) };
  f.conversations.push({ native: group.message.threadId, forward: 'on', last_inbound_at: null });
  f.ep.policy.inbound.groupMode = 'none';
  assert.equal(converter.convert(group, f.ep).length, 1);
  f.conversations[1].forward = 'default';
  assert.deepEqual(converter.convert(group, f.ep), []);
  f.conversations[1].forward = 'on'; f.ep.policy.inbound.userBlocklist = ['wxid_fixture_friend'];
  assert.deepEqual(converter.convert(group, f.ep), []);
});

test('A4: token buckets replenish, enforce burst atomically, and apply changed limits', () => {
  const limiter = new SendRateLimiter();
  const limits = [{ key: 'conversation', perMinute: 60, burst: 2 }, { key: 'endpoint', perMinute: 120, burst: 2 }, { key: 'instance', perMinute: 240, burst: 2 }];
  assert.equal(limiter.take(limits, 0), 0); assert.equal(limiter.take(limits, 0), 0);
  assert.equal(limiter.take(limits, 0), 1000);
  assert.equal(limiter.take(limits, 500), 500);
  assert.equal(limiter.take(limits, 1000), 0);
  limits[0].perMinute = 600;
  assert.equal(limiter.take(limits, 1000), 100);
  assert.equal(limiter.take(limits, 1100), 0);
});

for (const layer of ['conversation', 'endpoint', 'instance']) {
  test(`A4: ${layer} rate rejects with 1403, isolates endpoints/targets and hot applies`, async () => {
    const f = setup(), second = f.store.peer('user', 'wxid_fixture_other').num;
    Object.assign(f.ep.policy.rateLimit, { burst: 1, perConversationPerMinute: layer === 'conversation' ? 1 : 0, globalPerMinute: layer === 'endpoint' ? 1 : 0, onExceed: 'reject' });
    f.config.policy.instanceRateLimitPerMinute = layer === 'instance' ? 1 : 0;
    assert.equal((await f.send('fixture_first')).retcode, 0);
    assert.equal((await f.send('fixture_first')).retcode, 0);
    const limited = await f.send('fixture_second', layer === 'conversation' ? f.user : second);
    assert.equal(limited.retcode, 1403); assert.match(limited.message, /rate limit/);
    assert.equal(f.posts(), 1); assert.equal(f.sends.length, 1);
    if (layer === 'conversation') assert.equal((await f.send('fixture_other', second)).retcode, 0);
    if (layer === 'endpoint') { f.ep.id = 'fixture_other_endpoint'; assert.equal((await f.send('fixture_other', second)).retcode, 0); }
    if (layer === 'instance') { f.ep.id = 'fixture_other_endpoint'; assert.equal((await f.send('fixture_other', second)).retcode, 1403); }
    f.ep.policy.rateLimit.perConversationPerMinute = 0; f.ep.policy.rateLimit.globalPerMinute = 0; f.config.policy.instanceRateLimitPerMinute = 0;
    assert.equal((await f.send('fixture_hot')).retcode, 0);
  });
}

test('A4: queue delays send, pending deadline is 1504/inflight, duplicate keys submit once', async () => {
  const f = setup(10);
  Object.assign(f.ep.policy.rateLimit, { burst: 1, perConversationPerMinute: 600, globalPerMinute: 0 });
  assert.equal((await f.send('fixture_first')).retcode, 0);
  const result = await f.send('fixture_queued');
  assert.equal(result.retcode, 1504); assert.equal(result.data.state, 'inflight');
  assert.match(result.message, /waiting for the rate limit/);
  assert.equal(f.posts(), 1); assert.equal(f.sends[1].state, 'prepared');
  assert.equal((await f.send('fixture_queued')).retcode, 1504);
  f.ep.policy.rateLimit.perConversationPerMinute = 0;
  await Promise.all(f.dispatcher.active.values());
  assert.equal(f.posts(), 2); assert.equal(f.sends[1].state, 'accepted');
  assert.equal((await f.send('fixture_queued')).retcode, 0); assert.equal(f.posts(), 2);
});

test('A4: queue can acquire a token and finish within the original deadline', async () => {
  const f = setup(200);
  Object.assign(f.ep.policy.rateLimit, { burst: 1, perConversationPerMinute: 3000, globalPerMinute: 0 });
  assert.equal((await f.send('fixture_first')).retcode, 0);
  const started = Date.now();
  assert.equal((await f.send('fixture_queued')).retcode, 0);
  assert.ok(Date.now() - started >= 10);
  assert.equal(f.posts(), 2);
});

test('A4: an already queued send reads replacement config and hot reject mode', async () => {
  const f = setup(250);
  Object.assign(f.ep.policy.rateLimit, { burst: 1, perConversationPerMinute: 1 });
  assert.equal((await f.send('fixture_first')).retcode, 0);
  const queued = f.send('fixture_queued');
  await new Promise(resolve => setTimeout(resolve, 10));
  f.config.endpoints = [{ ...f.ep, policy: { ...f.ep.policy, rateLimit: { ...f.ep.policy.rateLimit, onExceed: 'reject' } } }];
  const result = await queued;
  assert.equal(result.retcode, 1403); assert.match(result.message, /rate limit/);
  assert.equal(f.posts(), 1);
});

test('A5: replied_only requires recent inbound, mapped_only still rejects unmapped IDs', async () => {
  const f = setup(); f.ep.policy.outbound.targetScope = 'replied_only';
  assert.equal((await f.send('fixture_key')).retcode, 1403);
  f.conversations.push({ native: 'wxid_fixture_friend', forward: 'default', last_inbound_at: new Date(Date.now() - 7200_000).toISOString() });
  assert.equal((await f.send('fixture_key')).retcode, 1403);
  f.conversations[0].last_inbound_at = new Date().toISOString();
  assert.equal((await f.send('fixture_key')).retcode, 0);
  f.ep.policy.outbound.targetScope = 'mapped_only';
  assert.equal((await f.send('fixture_unknown', 42)).retcode, 1400);
});

test('A6: list comments are removed at config boundary, persisted/reloaded cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-f1-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = new ConfigStore({ dataDir: dir });
  await config.createEndpoint({ 'endpoints[].id': 'fixture_endpoint', 'endpoints[].policy.inbound.groupAllowlist': [' fixture_group@chatroom # note', '# comment'], 'endpoints[].policy.inbound.groupBlocklist': ['fixture_block@chatroom # note'], 'endpoints[].policy.inbound.userBlocklist': [' wxid_fixture_block # note'], 'endpoints[].policy.actions.deny': [' delete_msg # note'] });
  await config.patchGlobal(config.revision, { 'media.fileUri.allowedDirs': ['/tmp/fixture # directory'] });
  const tree = new ConfigStore({ dataDir: dir }).gatewayConfig(), policy = tree.endpoints[0].policy;
  assert.deepEqual(policy.inbound.groupAllowlist, ['fixture_group@chatroom']); assert.deepEqual(policy.inbound.groupBlocklist, ['fixture_block@chatroom']);
  assert.deepEqual(policy.inbound.userBlocklist, ['wxid_fixture_block']); assert.deepEqual(policy.actions.deny, ['delete_msg']);
  assert.deepEqual(tree.media.fileUri.allowedDirs, ['/tmp/fixture']);
});

test('A8/A9: panel bypasses endpoint gates, global admin off and upstream scope still refuse', async () => {
  const f = setup(), group_id = f.store.peer('group', 'fixture_group@chatroom').num;
  const operation = { id: 'fixture_operation', state: 'succeeded' };
  f.native.renameGroup = async () => operation; f.native.acceptContactRequest = async () => operation;
  f.native.message = async () => message({ direction: 'outgoing' }); f.native.recall = async () => operation;
  const message_id = f.store.message(binding.accountId, 'fixture_message').num;
  f.ep.policy.actions.deny = ['set_group_name', 'delete_msg', 'set_friend_add_request'];
  const requests: ActionRequest[] = [{ action: 'set_group_name', params: { group_id, group_name: 'Fixture' } }, { action: 'delete_msg', params: { message_id } }, { action: 'set_friend_add_request', params: { flag: friendRequestFlag('fixture_request', '1') } }];
  for (const request of requests) {
    assert.equal((await f.dispatcher.invoke(request, { kind: 'endpoint', endpointId: f.ep.id })).retcode, 1403);
    assert.equal((await f.dispatcher.invoke(request, { kind: 'panel' })).retcode, 0);
  }
  f.config.features.groupAdmin = false; f.ep.policy.actions.groupAdmin = true; f.ep.policy.actions.deny = [];
  for (const identity of [{ kind: 'panel' as const }, { kind: 'endpoint' as const, endpointId: f.ep.id }]) assert.equal((await f.dispatcher.invoke(requests[0], identity)).retcode, 1403);
  const caps = await f.dispatcher.invoke({ action: 'wechat_get_capabilities', params: {} }, { kind: 'panel' });
  assert.ok(!caps.data.actions.includes('set_group_name'));
  f.config.features.groupAdmin = true;
  f.native.renameGroup = async () => { throw Object.assign(new Error('scope'), { status: 403 }); };
  assert.equal((await f.dispatcher.invoke(requests[0], { kind: 'panel' })).retcode, 1403);
});

test('B8: filtered delivery persists in same transaction before ACK and replay does not duplicate', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-f1-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ContractStore({ path: join(dir, 'store.sqlite') }); t.after(() => store.close()); store.bind(binding);
  const ep = endpoint(); Object.assign(ep, { enabled: true, outbox: { maxMB: 16, onFull: 'drop_oldest', whileDisabled: 'skip' } });
  store.setConversation('wxid_fixture_friend', 'off');
  let acks = 0;
  const native = fakeNative({ ack: async () => { acks++; assert.equal(store.deliveries(binding.accountId, 'fixture_message')[0].state, 'filtered'); } });
  const intake = new Intake({ dbId: 'fixture', store, native, converter: new TextEventConverter(native, store, binding), endpoints: () => [ep], newestCursor: async () => '0', stream: async function* () {}, reconnectBackoffMs: [10] });
  await intake.accept(event); await intake.accept(event);
  assert.equal(acks, 2); assert.equal(store.pending(ep.id, 10).length, 0);
  assert.equal(store.deliveries(binding.accountId, 'fixture_message').length, 1);
  assert.equal(store.conversations()[0].last_inbound_at, event.createdAt);
});

test('C: file URL and record capability calls have canonical runtime logging names', () => {
  for (const name of ['get_private_file_url', 'get_group_file_url', 'can_send_record']) assert.equal(DEBUG_ACTIONS.find(action => action.name === name)?.name, name);
});

test('B1: messageTypes filters per endpoint without affecting other endpoints', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-b1-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ContractStore({ path: join(dir, 'store.sqlite') }); t.after(() => store.close()); store.bind(binding);
  const epFiltered = endpoint(); epFiltered.id = 'ep_text_only'; epFiltered.enabled = true;
  epFiltered.outbox = { maxMB: 16, onFull: 'drop_oldest', whileDisabled: 'skip' };
  epFiltered.policy.inbound.messageTypes = ['M01'];
  const epAll = endpoint(); epAll.id = 'ep_all'; epAll.enabled = true;
  epAll.outbox = { maxMB: 16, onFull: 'drop_oldest', whileDisabled: 'skip' };
  const msgs = new Map([
    ['msg_text', message({ id: 'msg_text', type: 1, body: 'hello' })],
    ['msg_img', message({ id: 'msg_img', type: 3, body: '' })],
  ]);
  const native = fakeNative({
    message: async id => msgs.get(id)!,
    ack: async () => {},
  });
  const intake = new Intake({
    dbId: 'fixture', store, native, converter: new TextEventConverter(native, store, binding),
    endpoints: () => [epFiltered, epAll], newestCursor: async () => '0', stream: async function* () {}, reconnectBackoffMs: [10],
  });
  await intake.accept({ kind: 'message.committed', cursor: '1', createdAt: new Date().toISOString(), data: { messageId: 'msg_text', threadId: 'wxid_fixture_friend', origin: 'live', direction: 'incoming' } });
  await intake.accept({ kind: 'message.committed', cursor: '2', createdAt: new Date().toISOString(), data: { messageId: 'msg_img', threadId: 'wxid_fixture_friend', origin: 'live', direction: 'incoming' } });
  assert.equal(store.pending('ep_text_only', 10).length, 1);
  assert.equal(store.pending('ep_all', 10).length, 2);
  assert.equal(store.deliveries(binding.accountId, 'msg_img').find(d => d.endpoint_id === 'ep_text_only')?.state, 'filtered');
});

test('B3: forwardRecalls and forwardFriendRequests gate recall and friend request events per endpoint', async () => {
  const f = setup();
  const converter = new TextEventConverter(f.native, f.store, binding);
  const recallNum = f.store.message(binding.accountId, 'fixture_msg', { threadId: 'wxid_fixture_friend', serverId: '999' });
  const recallPrepared = {
    event: { kind: 'message.recalled' as const, cursor: '2', createdAt: new Date().toISOString(), data: { messageId: 'fixture_msg', threadId: 'wxid_fixture_friend', serverId: '999' } },
    recalled: recallNum,
    message: message({ id: 'fixture_msg', serverId: '999' }),
  };
  assert.equal(converter.convert(recallPrepared, f.ep).length, 1);
  f.ep.policy.inbound.forwardRecalls = false;
  assert.equal(converter.convert(recallPrepared, f.ep).length, 0);

  const reqPrepared = {
    event: { kind: 'friend_request.updated' as const, cursor: '3', createdAt: new Date().toISOString(), data: { requestId: 'req_1' } },
    friendRequest: { id: 'req_1', version: '1', direction: 'incoming' as const, actionable: true, peerId: 'wxid_fixture_new', message: 'hi' } as never,
  };
  assert.equal(converter.convert(reqPrepared, f.ep).length, 1);
  f.ep.policy.inbound.forwardFriendRequests = false;
  assert.equal(converter.convert(reqPrepared, f.ep).length, 0);
});

test('B5: minIntervalMs delays consecutive split parts of a send request', async () => {
  const memory = memoryStore(), ep = endpoint();
  ep.policy.rateLimit.minIntervalMs = 40;
  const config = { features: { groupAdmin: true }, policy: { instanceRateLimitPerMinute: 0 }, endpoints: [ep] } as GatewayConfig;
  const sendTimes: number[] = [];
  let seq = 0;
  const native = fakeNative({
    send: async () => {
      sendTimes.push(Date.now());
      return { id: `fixture_send_${++seq}`, accountId: binding.accountId, state: 'accepted', localMessageId: `fixture_out_${seq}`, serverId: null, destination: 'wxid_fixture_friend', clientId: null, createdAt: '', errorCode: null };
    },
  });
  const dispatcher = new OneBotDispatcher({ store: memory.store, binding, native, endpoint: () => ep, panelEndpoint: ep, sendTimeoutMs: 2000, config: () => config });
  const user_id = memory.store.peer('user', 'wxid_fixture_friend').num;
  const res = await dispatcher.invoke({
    action: 'send_private_msg',
    params: {
      user_id,
      idempotency_key: 'fixture_split_gap',
      message: [
        { type: 'text', data: { text: 'part one' } },
        { type: 'share', data: { url: 'https://example.com', title: 'Example' } },
        { type: 'text', data: { text: 'part three' } },
      ],
    },
  }, { kind: 'endpoint', endpointId: ep.id });
  assert.equal(res.retcode, 0);
  assert.equal(sendTimes.length, 3);
  assert.ok(sendTimes[1] - sendTimes[0] >= 30, `expected >=30ms gap between part 0 and 1, got ${sendTimes[1] - sendTimes[0]}ms`);
  assert.ok(sendTimes[2] - sendTimes[1] >= 30, `expected >=30ms gap between part 1 and 2, got ${sendTimes[2] - sendTimes[1]}ms`);
});

test('B10: officialAccountAsNotice and systemAsNotice work without ticking T04/T05 in conversationTypes', async () => {
  const f = setup();
  const converter = new TextEventConverter(f.native, f.store, binding);
  // Default conversationTypes has T01/T02/T03 only; also disable privateEnabled to ensure T04/T05 aren't blocked by private filter.
  f.ep.policy.inbound.conversationTypes = ['T01', 'T02', 'T03'];
  f.ep.policy.inbound.privateEnabled = false;

  const oaPrepared = {
    event,
    message: message({ id: 'msg_oa', threadId: 'gh_fixture_official', senderId: 'gh_fixture_official' }),
    contact: { id: 'gh_fixture_official', classification: { category: 'business', namespace: 'official' } } as never,
  };
  const sysPrepared = {
    event,
    message: message({ id: 'msg_sys', threadId: 'filehelper', senderId: 'filehelper' }),
    contact: { id: 'filehelper', classification: { category: 'system', namespace: 'system' } } as never,
  };

  assert.equal(converter.convert(oaPrepared, f.ep).length, 0);
  assert.equal(converter.convert(sysPrepared, f.ep).length, 0);

  f.ep.policy.inbound.officialAccountAsNotice = true;
  const oaEvents = converter.convert(oaPrepared, f.ep);
  assert.equal(oaEvents.length, 1);
  assert.equal(oaEvents[0].post_type, 'notice');
  assert.equal('notice_type' in oaEvents[0] && oaEvents[0].notice_type, 'wechat_official_message');

  f.ep.policy.inbound.systemAsNotice = true;
  const sysEvents = converter.convert(sysPrepared, f.ep);
  assert.equal(sysEvents.length, 1);
  assert.equal(sysEvents[0].post_type, 'notice');
  assert.equal('notice_type' in sysEvents[0] && sysEvents[0].notice_type, 'wechat_system');
});
