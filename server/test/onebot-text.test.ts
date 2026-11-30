import test from 'node:test';
import assert from 'node:assert/strict';
import { TextEventConverter } from '../src/inbound/converter.ts';
import { OneBotDispatcher } from '../src/actions/onebot.ts';
import { parseCQ, formatCQ, normalizeOutgoingMessage, planOutboundParts } from '../src/message/index.ts';
import { binding, endpoint, fakeNative, memoryStore, message } from './support/onebot/fakes.ts';
import type { NativeSendIntent } from '../src/contract/native.ts';
const event = { kind: 'message.committed' as const, cursor: '1', createdAt: '2026-01-01T00:00:00Z', data: { messageId: 'fixture_message', threadId: 'wxid_fixture_friend', origin: 'live', direction: 'incoming' } };
const intent = (state = 'accepted'): NativeSendIntent => ({ accountId: binding.accountId, clientId: null, createdAt: '', destination: 'wxid_fixture_friend', errorCode: null, id: 'fixture_send', localMessageId: state === 'accepted' ? 'fixture_sent_message' : null, serverId: '18446744073709551615', state });
function setup(overrides = {}, timeout = 30) {
  const memory = memoryStore(), ep = endpoint(), native = fakeNative(overrides);
  const dispatcher = new OneBotDispatcher({ native, store: memory.store, binding, endpoint: () => ep, panelEndpoint: ep, sendTimeoutMs: timeout });
  const user = memory.store.peer('user', 'wxid_fixture_friend').num;
  const invoke = (action, params = {}, identity = { kind: 'endpoint', endpointId: ep.id }) => dispatcher.invoke({ action, params }, identity);
  const send = (message = 'hello', key = 'fixture_key') => invoke('send_private_msg', { user_id: user, message, idempotency_key: key });
  return { ...memory, dispatcher, ep, native, user, invoke, send };
}
test('CQ text/parameter escaping round trips, including nested entities and auto_escape', () => {
  const segments = [{ type: 'text', data: { text: '&amp;[,]😀' } }, { type: 'at', data: { qq: '1,[]&' } }, { type: 'reply', data: { id: '123' } }];
  assert.deepEqual(parseCQ(formatCQ(segments)), segments);
  assert.deepEqual(normalizeOutgoingMessage('[CQ:at,qq=123]', true), [{ type: 'text', data: { text: '[CQ:at,qq=123]' } }]);
  assert.throws(() => normalizeOutgoingMessage([{ type: 'text', data: { text: 123 } }]));
});
test('prepare reads once outside transaction; per-endpoint formats and policies reuse the snapshot', async () => {
  const mem = memoryStore(); let reads = 0;
  const native = fakeNative({ message: async () => { assert.equal(mem.inTransaction(), false); reads++; return message(); } });
  const converter = new TextEventConverter(native, mem.store, binding), ep = endpoint();
  const prepared = await converter.prepare(event);
  const first = mem.store.transaction(() => converter.convert(prepared, ep))[0];
  assert.equal(first.post_type, 'message'); assert.equal(first.wechat.server_id, '18446744073709551615');
  assert.equal(first.sender.wechat.platform, 'wechat');
  ep.messageFormat = 'string'; assert.equal(converter.convert(prepared, ep)[0].message, 'fixture text');
  ep.policy.inbound.privateEnabled = false; assert.deepEqual(converter.convert(prepared, ep), []);
  assert.equal(reads, 1);
  assert.deepEqual(converter.convert({ ...prepared, event: { ...event, data: { ...event.data, origin: 'history' } } }, endpoint()), []);
  for (const origin of ['catchup', 'local_send']) assert.equal(converter.convert({ ...prepared, event: { ...event, data: { ...event.data, origin } } }, endpoint()).length, 1);
  assert.deepEqual(converter.convert({ ...prepared, event: { ...event, kind: 'message.updated' } }, endpoint()), []);
});
test('group at-self, role/card fallback, native allow/block lists, self reporting and unsupported kinds', async () => {
  const mem = memoryStore(), ep = endpoint(); const group = 'fixture_group@chatroom';
  let m = message({ threadId: group, body: '@Fixture\u2005hello', mentions: { state: 'known', self: true, all: false, source: null, userIds: [binding.ownUsername] } });
  const converter = new TextEventConverter(fakeNative({ message: async () => m }), mem.store, binding);
  ep.policy.inbound.groupAtSelfOnly = true;
  let prepared = await converter.prepare(event); let converted = converter.convert(prepared, ep)[0];
  assert.equal(converted.sender.card, 'Fixture'); assert.equal(converted.sender.role, 'member'); assert.equal(converted.sender.wechat.role_known, false);
  assert.ok(converted.message.some(s => s.type === 'at'));
  ep.policy.inbound.groupMode = 'allowlist'; assert.deepEqual(converter.convert(prepared, ep), []);
  ep.policy.inbound.groupAllowlist = [group]; assert.equal(converter.convert(prepared, ep).length, 1);
  ep.policy.inbound.groupMode = 'blocklist'; ep.policy.inbound.groupBlocklist = [group]; assert.deepEqual(converter.convert(prepared, ep), []);
  ep.policy.inbound.groupMode = 'all'; m = message({ direction: 'outgoing' }); prepared = await converter.prepare(event);
  assert.deepEqual(converter.convert(prepared, ep), []); ep.reportSelfMessage = true; assert.equal(converter.convert(prepared, ep)[0].post_type, 'message_sent');
  m = message({ type: 999 }); prepared = await converter.prepare(event); assert.equal(converter.convert(prepared, ep)[0].message[0].type, 'wechat_unsupported');
});
test('quote serverId resolves through history before transaction and maps the actual native message ID', async () => {
  const quoted = message({ id: 'fixture_quote' }), mem = memoryStore();
  const converter = new TextEventConverter(fakeNative({ message: async () => message({ quote: { serverId: quoted.serverId } }), history: async () => ({ items: [quoted], nextCursor: null }) }), mem.store, binding);
  const prepared = await converter.prepare(event), converted = mem.store.transaction(() => converter.convert(prepared, endpoint()))[0];
  const reply = converted.message.find(s => s.type === 'reply');
  assert.equal(mem.store.nativeMessage(Number(reply.data.id)).native, quoted.id);
});
test('text/at/reply merge and use UTF-16 positions, unknown mappings reject before send', async () => {
  const plan = await planOutboundParts([{ type: 'reply', data: { id: '1' } }, { type: 'text', data: { text: '😀' } }, { type: 'at', data: { qq: '2' } }], { targetKind: 'group', threadId: 'fixture_group@chatroom', unsupportedPolicy: 'reject', resolveUserPeer: () => 'wxid_fixture_friend', resolveMessage: () => ({ native: 'fixture_quote', serverId: '18446744073709551615', threadId: 'fixture_group@chatroom' }), resolveMentionName: async () => 'Fixture' });
  assert.equal(plan.parts.length, 1); assert.equal(plan.parts[0].request.mentions.positions[0].start, 2); assert.equal(plan.parts[0].request.quote.serverId, '18446744073709551615');
});
test('intent precedes send, upstream keys isolate endpoints, accepted receipts and duplicate keys never resend', async () => {
  let posts = 0; const h = setup({ send: async (payload, headers) => { posts++; assert.equal(h.sends[0].state, 'inflight'); assert.equal(headers['Idempotency-Key'], 'fixture_endpoint:fixture_key#0'); return intent(); } });
  const result = await h.send(); assert.equal(result.retcode, 0); assert.equal(result.data.wechat_message_ids.length, 1);
  assert.deepEqual(await h.send(), result); assert.equal(posts, 1);
  assert.equal((await h.send('different')).wording, 'idempotency_conflict'); assert.equal(posts, 1);
  h.ep.id = 'fixture_endpoint_two'; await h.send(); assert.equal(h.sends.length, 2);
});
test('unsupported segments reject atomically or drop with receipt reporting; unmapped target is 1400', async () => {
  let posts = 0; const h = setup({ send: async () => { posts++; return intent(); } });
  const content = [{ type: 'text', data: { text: 'hello' } }, { type: 'face', data: { id: '1' } }];
  assert.equal((await h.send(content)).retcode, 1400); assert.equal(posts, 0);
  h.ep.policy.unsupportedSegment = 'drop'; assert.deepEqual((await h.send(content)).data.dropped_segments, ['face']);
  const unknown = await h.invoke('send_private_msg', { user_id: 42, message: 'hello' }); assert.equal(unknown.retcode, 1400); assert.equal(unknown.wording, 'unknown_id');
  for (const action of ['set_group_ban', 'set_group_whole_ban', 'set_group_admin', 'send_poke', 'send_private_forward_msg', 'send_group_forward_msg']) assert.equal((await h.invoke(action)).retcode, 1404);
});
test('deadline returns 1504 inflight and read-only status follows completion', async () => {
  let posts = 0, current = intent('queued'); const h = setup({ send: async () => { posts++; return current; }, sendByKey: async () => current }, 15);
  const r = await h.send(); assert.equal(r.status, 'failed'); assert.equal(r.retcode, 1504); assert.equal(r.wording, 'send_pending'); assert.equal(r.data.state, 'inflight'); assert.equal(h.sends[0].state, 'inflight');
  current = intent(); const status = await h.invoke('wechat_get_send_status', { idempotency_key: 'fixture_key' }); assert.equal(status.data.state, 'accepted'); assert.equal(posts, 1);
});
test('hung POST meets deadline, duplicate key never posts again, late result settles durable state', async () => {
  let resolve, posts = 0; const post = new Promise(r => { resolve = r; }); const h = setup({ send: async () => { posts++; return post; } }, 10);
  const before = Date.now(); const first = await h.send(); assert.ok(Date.now() - before < 150); assert.equal(first.retcode, 1504); assert.equal(first.data.state, 'needs_review');
  assert.equal((await h.send()).retcode, 1504); assert.equal(posts, 1);
  resolve(intent()); await h.dispatcher.active.values().next().value; assert.equal(h.sends[0].state, 'accepted');
});
test('uncertain errors, native busy, version compatibility, capability wire and get_msg extensions', async () => {
  const h = setup({ send: async () => { throw Error('lost response'); } });
  assert.equal((await h.send()).wording, 'send_uncertain');
  assert.equal((await h.invoke('get_version_info')).data.platform, 'wechat'); h.ep.compat.identity = 'napcat'; assert.equal((await h.invoke('get_version_info')).data.app_name, 'NapCat');
  assert.deepEqual((await h.invoke('wechat_get_capabilities')).data.segments, ['text', 'at', 'reply', 'image', 'record', 'video', 'file', 'share', 'location', 'wechat_forward']);
  const row = h.store.message(binding.accountId, 'fixture_message'); const view = await h.invoke('get_msg', { message_id: row.num }); assert.equal(view.data.sender.wechat.platform, 'wechat');
  const busy = setup({ account: async () => ({ authenticated: false }), send: async () => { throw Error('must not send'); } }); assert.equal((await busy.send()).retcode, 1503);
});
test('unknown mention state stays text and unknown events skip without native reads', async () => {
  const mem = memoryStore(), ep = endpoint();
  const converter = new TextEventConverter(fakeNative({ message: async () => message({ mentions: { state: 'future', self: true, userIds: [binding.ownUsername], all: null, source: null } }) }), mem.store, binding);
  const prepared = await converter.prepare(event); assert.deepEqual(converter.convert(prepared, ep)[0].message, [{ type: 'text', data: { text: 'fixture text' } }]);
  const unknown = await converter.prepare({ ...event, kind: 'future_event' }); assert.deepEqual(converter.convert(unknown, ep), []);
});
test('group send uses mapped native IDs, member mentionName and @all permission', async () => {
  let sent; const h = setup({ send: async payload => { sent = payload; return { ...intent(), destination: 'fixture_group@chatroom' }; } });
  const group = h.store.peer('group', 'fixture_group@chatroom').num;
  const result = await h.invoke('send_group_msg', { group_id: group, message: [{ type: 'at', data: { qq: h.user } }, { type: 'text', data: { text: 'hello' } }] });
  assert.equal(result.retcode, 0); assert.equal(sent.mentions.userIds[0], 'wxid_fixture_friend'); assert.match(sent.text, /@Fixture/);
  const denied = await h.invoke('send_group_msg', { group_id: group, message: '[CQ:at,qq=all]' }); assert.equal(denied.retcode, 1403);
});
test('resolve wire is bidirectional, send status isolates endpoints and action policy is enforced', async () => {
  const h = setup({ send: async () => intent() });
  assert.equal((await h.invoke('wechat_resolve_id', { kind: 'user', id: h.user })).data.wechat_id, 'wxid_fixture_friend');
  assert.equal((await h.invoke('wechat_resolve_id', { kind: 'user', wechat_id: 'wxid_fixture_friend' })).data.id, h.user);
  await h.send(); h.ep.id = 'fixture_other_endpoint'; assert.equal((await h.invoke('wechat_get_send_status', { idempotency_key: 'fixture_key' })).retcode, 1400);
  h.ep.policy.actions.send = false; assert.equal((await h.send()).retcode, 1403);
  h.ep.policy.actions.deny.push('get_version_info'); assert.equal((await h.invoke('get_version_info')).retcode, 1403);
});
test('hung status read after acknowledgement stays inflight, and late stale reads do not downgrade acceptance', async () => {
  let release; const status = new Promise(resolve => { release = resolve; }); const h = setup({ send: async () => intent('queued'), sendByKey: async () => status }, 70);
  const result = await h.send(); assert.equal(result.data.state, 'inflight'); assert.equal(result.wording, 'send_pending');
  h.dispatcher.record(h.sends[0], intent()); release(intent('queued'));
  await h.dispatcher.active.values().next().value; assert.equal(h.sends[0].state, 'accepted');
});
test('a hung mention lookup cannot hold a send beyond its deadline or submit later', async () => {
  let release, posts = 0; const lookup = new Promise(resolve => { release = resolve; });
  const h = setup({ member: async () => lookup, send: async () => { posts++; return intent(); } }, 10);
  const group = h.store.peer('group', 'fixture_group@chatroom').num;
  const result = await h.invoke('send_group_msg', { group_id: group, message: [{ type: 'at', data: { qq: h.user } }] });
  assert.equal(result.wording, 'native_read_timeout'); assert.equal(h.sends.length, 0);
  release({ member: null }); await new Promise(resolve => setImmediate(resolve)); assert.equal(posts, 0);
});
test('unavailable quotes degrade to text with stable log codes and only the first reply is used', async () => {
  const base = { targetKind: 'user' as const, threadId: 'wxid_fixture_friend', unsupportedPolicy: 'reject' as const, resolveUserPeer: () => undefined };
  for (const [resolved, code] of [
    [undefined, 'quote_message_not_found'],
    [{ native: 'fixture_quote', threadId: 'fixture_other', serverId: '123' }, 'quote_thread_mismatch'],
    [{ native: 'fixture_quote', threadId: base.threadId, serverId: null }, 'quote_target_unavailable'],
  ] as const) {
    const logs: string[] = [];
    const plan = await planOutboundParts([{ type: 'reply', data: { id: '1' } }, { type: 'text', data: { text: 'hello' } }, { type: 'reply', data: { id: '2' } }], { ...base, resolveMessage: () => resolved, log: code => logs.push(code) });
    assert.deepEqual(plan.parts[0].request, { threadId: base.threadId, text: 'hello' });
    assert.deepEqual(logs, [code, 'extra_reply_ignored']);
  }
  let lookups = 0;
  const plan = await planOutboundParts([{ type: 'reply', data: { id: '1' } }, { type: 'reply', data: { id: '2' } }, { type: 'text', data: { text: 'hello' } }], { ...base, resolveMessage: () => { lookups++; return { native: 'fixture_first_quote', threadId: base.threadId, serverId: '123' }; } });
  assert.equal(lookups, 1); assert.equal(plan.parts[0].request.quote?.messageId, 'fixture_first_quote');
});
test('private and unmapped at render plain text, mixed all keeps only all in the native mention list', async () => {
  const base = { threadId: 'fixture_group@chatroom', unsupportedPolicy: 'reject' as const, resolveUserPeer: (id: number) => id === 1 ? 'wxid_fixture_friend' : undefined, resolveMessage: () => undefined, resolveMentionName: async () => 'Fixture', canMentionAll: async () => true };
  const individual = { type: 'at', data: { qq: '1' } }, all = { type: 'at', data: { qq: 'all' } }, unknown = { type: 'at', data: { qq: '999' } };
  const privatePlan = await planOutboundParts([individual, unknown, all], { ...base, targetKind: 'user' });
  assert.equal(privatePlan.parts[0].request.text, '@Fixture@999@all'); assert.equal(privatePlan.parts[0].request.mentions, undefined);
  const groupUnknown = await planOutboundParts([unknown], { ...base, targetKind: 'group' });
  assert.equal(groupUnknown.parts[0].request.text, '@999'); assert.equal(groupUnknown.parts[0].request.mentions, undefined);
  for (const segments of [[individual, all], [all, individual]]) {
    const plan = await planOutboundParts(segments, { ...base, targetKind: 'group' });
    const request = plan.parts[0].request;
    assert.equal(request.mentions?.all, true); assert.equal(request.mentions?.userIds, undefined);
    assert.equal(request.mentions?.positions?.length, 1);
    const position = request.mentions!.positions![0]; assert.equal(request.text.slice(position.start, position.end), '@all\u2005');
    assert.ok(request.text.includes('@Fixture'));
    await assert.rejects(planOutboundParts(segments, { ...base, targetKind: 'group', canMentionAll: async () => false }), error => error.retcode === 1403);
  }
  await assert.rejects(planOutboundParts([{ type: 'reply', data: { id: '1' } }], { ...base, targetKind: 'user' }), error => error.retcode === 1400 && error.wording === 'empty_message');
});
test('dispatcher logs quote fallback, sends plain private at, and distinguishes unknown key from unsupported action', async () => {
  const sent: unknown[] = [], logs: string[] = [];
  const h = setup({ send: async payload => { sent.push(payload); return intent(); } });
  h.store.appendEndpointLog = row => { logs.push(row.summary); };
  const result = await h.send([{ type: 'reply', data: { id: '999' } }, { type: 'at', data: { qq: String(h.user) } }, { type: 'text', data: { text: ' hello' } }]);
  assert.equal(result.retcode, 0); assert.deepEqual(sent, [{ threadId: 'wxid_fixture_friend', text: '@Fixture hello' }]); assert.deepEqual(logs, ['quote_message_not_found']);
  const missing = await h.invoke('wechat_get_send_status', { idempotency_key: 'fixture_missing_key' }); assert.equal(missing.retcode, 1400); assert.equal(missing.wording, 'send_not_found');
  assert.equal((await h.invoke('send_poke')).retcode, 1404);
});

test('private allowlist: only listed peers pass, empty list keeps all private chats, groups unaffected', async () => {
  const mem = memoryStore();
  const converter = new TextEventConverter(fakeNative({ message: async () => message() }), mem.store, binding), ep = endpoint();
  const prepared = await converter.prepare(event); // private chat with wxid_fixture_friend
  assert.equal(mem.store.transaction(() => converter.convert(prepared, ep)).length, 1);
  ep.policy.inbound.privateAllowlist = ['wxid_fixture_other'];
  assert.deepEqual(mem.store.transaction(() => converter.convert(prepared, ep)), []);
  ep.policy.inbound.privateAllowlist = ['wxid_fixture_other', 'wxid_fixture_friend'];
  assert.equal(mem.store.transaction(() => converter.convert(prepared, ep)).length, 1);
});
