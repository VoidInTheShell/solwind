import assert from 'node:assert/strict';
import { mkdtemp, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import WebSocket from 'ws';
import { startGateway } from '../src/runtime/gateway.ts';
import { startFakeNative } from './fake-native.ts';

const TOKEN = 'fixture-onebot-token';
const HUGE_SERVER_ID = '18446744073709551615';

// Bounded polling is only for externally observable progress (ACKs, cursors,
// socket frames). There are no arbitrary sleeps used to infer completion.
async function waitFor(read, label = 'observable progress', timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (true) {
    const result = await read();
    if (result) return result;
    if (Date.now() >= deadline) assert.fail(`Timed out waiting for ${label}`);
    await delay(10);
  }
}
function ok(result) {
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.equal(result.retcode, 0);
  return result.data;
}
function failed(result, message, retcode) {
  assert.equal(result.status, 'failed', JSON.stringify(result));
  assert.equal(result.message, message);
  if (retcode !== undefined) assert.equal(result.retcode, retcode);
  return result.data;
}
function pending(result, key, state) {
  assert.equal(result.status, 'failed');
  assert.equal(result.retcode, 1504);
  assert.equal(result.wording, 'send_pending');
  assert.match(result.message, /still processing/);
  assert.deepEqual(result.data, { message_id: null, idempotency_key: key, state: 'inflight', wechat_message_ids: [] });
  return result.data;
}
function safeId(id) { assert.ok(Number.isSafeInteger(id) && id > 0, `Not a safe OneBot ID: ${id}`); }

async function fixture(t, nativeOptions = {}, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'onebot-integration-'));
  await chmod(dir, 0o700);
  let native, gateway;
  const sockets = new Set();
  async function closeSockets() {
    await Promise.all([...sockets].map(async ws => {
      if (ws.readyState === WebSocket.CLOSED) return;
      const closed = once(ws, 'close');
      ws.terminate();
      await closed;
    }));
    sockets.clear();
  }
  t.after(async () => {
    // Every resource is released even if setup or an assertion fails.
    try { await closeSockets(); }
    finally {
      try { await gateway?.close(); }
      finally { try { await native?.close(); } finally { await rm(dir, { recursive: true, force: true }); } }
    }
  });
  native = await startFakeNative(nativeOptions);
  const config = { databasePath: join(dir, 'db'), nativeUrl: native.url,
    nativeToken: 'fixture-native-token', accountId: native.accountId,
    initialCursor: null, maxPending: 10, sendTimeoutMs: 1000, requestTimeoutMs: 1000,
    transports: { host: '127.0.0.1', port: 0, accessToken: TOKEN, heartbeatMs: 60000 },
    ...overrides };
  async function start() {
    gateway = await startGateway(config, { log: () => {} });
    return gateway;
  }
  await start();
  const base = () => `http://127.0.0.1:${gateway.address().port}`;
  async function request(action, params = {}, extra = {}) {
    const response = await fetch(`${base()}/`, {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, params, ...extra }), signal: AbortSignal.timeout(5000),
    });
    return response.json();
  }
  async function connect(path = '/event') {
    const ws = new WebSocket(`${base().replace('http:', 'ws:')}${path}`, {
      headers: { Authorization: `Bearer ${TOKEN}` }, handshakeTimeout: 3000,
    });
    sockets.add(ws);
    const values = [];
    let socketError;
    ws.on('message', value => values.push(JSON.parse(value.toString())));
    ws.on('error', error => { socketError = error; });
    await once(ws, 'open');
    return { ws, values,
      async next(predicate, label = 'WebSocket frame') {
        return waitFor(() => {
          if (socketError) throw socketError;
          return values.find(predicate);
        }, label);
      },
      async call(action, params = {}, echo = `call-${values.length}`) {
        ws.send(JSON.stringify({ action, params, echo }));
        return this.next(value => Object.hasOwn(value, 'echo') && isDeepStrictEqual(value.echo, echo), `WebSocket action ${action}`);
      },
      async close() {
        if (ws.readyState === WebSocket.CLOSED) return;
        const closed = once(ws, 'close');
        ws.close();
        await closed;
        sockets.delete(ws);
      },
    };
  }
  async function mappings() {
    const friends = ok(await request('get_friend_list'));
    const groups = ok(await request('get_group_list'));
    return { friends, groups, friend: friends.find(item => item.wechat.native_id === 'wxid_friend'),
      group: groups.find(item => item.wechat.native_id === 'group@chatroom') };
  }
  return { native, config, request, connect, mappings, base,
    get gateway() { return gateway; },
    async ready() { await waitFor(() => native.state.streams.size === 1 && gateway.status().good, 'native SSE subscription'); },
    async ack(event) { await waitFor(() => native.acks.includes(event.cursor), `native ACK ${event.cursor}`); },
    async restart() { await closeSockets(); await gateway.close(); await start(); },
  };
}

test('HTTP authentication, capabilities and stable self identity across restart', async t => {
  const h = await fixture(t);
  await h.ready();
  const unauthenticated = await fetch(`${h.base()}/get_login_info`, { signal: AbortSignal.timeout(3000) });
  assert.equal(unauthenticated.status, 401);
  await unauthenticated.arrayBuffer();
  const login = ok(await h.request('get_login_info', {}, { echo: { request: 'login', zero: 0 } }));
  safeId(login.user_id);
  assert.equal(login.nickname, 'wxid_self');
  const caps = ok(await h.request('wechat_get_capabilities'));
  assert.equal(caps.text, true);
  assert.equal(caps.single_account, true);
  assert.equal(caps.cached_contacts_not_verified_friends, true);
  for (const name of ['images', 'files', 'voice', 'video', 'mentions', 'quoted_replies', 'recall', 'group_management', 'group_member_counts']) {
    assert.equal(caps[name], false, name);
  }
  assert.deepEqual(ok(await h.request('can_send_image')), { yes: false });
  assert.deepEqual(ok(await h.request('can_send_record')), { yes: false });
  failed(await h.request('delete_msg', { message_id: 1 }), 'unsupported_action', 1404);
  assert.equal(h.native.sends.length, 0);
  await h.restart();
  await h.ready();
  assert.deepEqual(ok(await h.request('get_login_info')), login);
});

test('paginated friend/group mappings route text sends and preserve opaque huge native IDs', async t => {
  const h = await fixture(t);
  await h.ready();
  const { friend, group, friends, groups } = await h.mappings();
  assert.equal(friends.length, 2);
  assert.equal(groups.length, 2);
  safeId(friend.user_id); safeId(group.group_id);
  assert.notEqual(friend.user_id, group.group_id);
  assert.equal(group.wechat.member_count_known, false);
  assert.equal(Object.hasOwn(group, 'member_count'), false);
  assert.deepEqual(h.native.state.listRequests, [
    { resource: 'contacts', cursor: null }, { resource: 'contacts', cursor: '1' },
    { resource: 'groups', cursor: null }, { resource: 'groups', cursor: '1' },
  ]);
  assert.equal(ok(await h.request('get_stranger_info', { user_id: friend.user_id })).user_id, friend.user_id);
  assert.equal(ok(await h.request('get_group_info', { group_id: group.group_id })).group_id, group.group_id);
  const observedIntents = [];
  h.native.state.onPost = ({ key }) => observedIntents.push(h.gateway.store.send(key));
  const reply = await h.request('send_private_msg', { user_id: friend.user_id,
    message: [{ type: 'text', data: { text: 'hello ' } }, { type: 'text', data: { text: '[literal] & fixture' } }],
    idempotency_key: 'private-key' }, { echo: { nonce: ['opaque', 0] } });
  assert.deepEqual(reply.echo, { nonce: ['opaque', 0] });
  const receipt = ok(reply);
  safeId(receipt.message_id);
  assert.equal(receipt.wechat.state, 'accepted');
  assert.equal(receipt.wechat.idempotency_key, 'private-key');
  assert.equal(receipt.wechat.recipient_delivery_confirmed, false);
  assert.equal(typeof receipt.wechat.native_send_id, 'string');
  assert.ok(BigInt(receipt.wechat.native_send_id) > BigInt(Number.MAX_SAFE_INTEGER));
  const groupReceipt = ok(await h.request('send_group_msg', { group_id: group.group_id,
    message: 'group fixture', idempotency_key: 'group-key' }));
  assert.notEqual(groupReceipt.message_id, receipt.message_id);
  assert.deepEqual(h.native.state.postRequests.map(({ key, threadId, text }) => ({ key, threadId, text })), [
    { key: 'private-key', threadId: 'wxid_friend', text: 'hello [literal] & fixture' },
    { key: 'group-key', threadId: 'group@chatroom', text: 'group fixture' },
  ]);
  assert.equal(observedIntents.length, 2);
  for (const intent of observedIntents) assert.equal(intent.state, 'inflight', 'intent is durable before POST');
  const view = ok(await h.request('get_msg', { message_id: receipt.message_id }));
  assert.equal(view.message_id, receipt.message_id);
  assert.equal(view.wechat.native_message_id, h.native.sends[0].localMessageId);
  assert.equal(typeof view.wechat.native_message_id, 'string');
  assert.ok(BigInt(view.wechat.native_message_id) > BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(view.wechat.server_id, HUGE_SERVER_ID);
  assert.deepEqual(view.message, [{ type: 'text', data: { text: 'hello [literal] & fixture' } }]);
  assert.equal(view.raw_message, 'hello &#91;literal&#93; &amp; fixture');
  assert.equal(ok(await h.request('get_msg', { message_id: groupReceipt.message_id })).group_id, group.group_id);
  await h.restart();
  await h.ready();
  assert.equal(ok(await h.request('get_msg', { message_id: receipt.message_id })).wechat.native_message_id, view.wechat.native_message_id);
  assert.deepEqual(ok(await h.request('get_friend_list')), friends);
  assert.deepEqual(ok(await h.request('get_group_list')), groups);
});

test('unsupported image/CQ/mention segments and invalid targets never reach native sends', async t => {
  const h = await fixture(t);
  await h.ready();
  const { friend, group } = await h.mappings();
  for (const message of [[{ type: 'image', data: { file: 'fixture.png' } }],
    [{ type: 'at', data: { qq: 'all' } }], '[CQ:image,file=fixture.png]',
    [{ type: 'text', data: { text: 'fixture', extra: true } }]]) {
    failed(await h.request('send_private_msg', { user_id: friend.user_id, message }), 'unsupported_message_segment', 1400);
  }
  failed(await h.request('send_private_msg', { user_id: 999999, message: 'fixture' }), 'unknown_id', 1400);
  failed(await h.request('send_group_msg', { group_id: friend.user_id, message: 'fixture' }), 'unknown_id', 1400);
  failed(await h.request('send_msg', { user_id: friend.user_id, group_id: group.group_id, message: 'fixture' }), 'ambiguous_message_target', 1400);
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture', auto_escape: 'invalid' }), 'invalid_auto_escape', 1400);
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: '', idempotency_key: 'empty' }), 'invalid_text', 1400);
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture', idempotency_key: 'has space' }), 'invalid_idempotency_key', 1400);
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture', at: ['wxid_other'] }), 'invalid_send_parameters', 1400);
  failed(await h.request('get_msg', { message_id: 999999 }), 'unknown_id', 1400);
  assert.equal(h.native.state.postRequests.length, 0);
  assert.equal(h.native.sends.length, 0);
  // Explicit auto_escape is the opt-in for a literal CQ-looking string.
  const receipt = ok(await h.request('send_private_msg', { user_id: friend.user_id,
    message: '[CQ:image,file=literal]', auto_escape: true }));
  assert.equal(typeof receipt.wechat.idempotency_key, 'string');
  assert.equal(h.native.state.postRequests[0].text, '[CQ:image,file=literal]');
});

test('same idempotency key executes once concurrently and after restart; conflicting payloads fail', async t => {
  const h = await fixture(t);
  await h.ready();
  const { friend, group } = await h.mappings();
  const params = { user_id: friend.user_id, message: 'only once', idempotency_key: 'concurrent-key' };
  const replies = await Promise.all(Array.from({ length: 6 }, (_, i) => h.request('send_private_msg', params, { echo: i })));
  const receipt = ok(replies[0]);
  for (const [i, reply] of replies.entries()) { assert.deepEqual(ok(reply), receipt); assert.equal(reply.echo, i); }
  assert.equal(h.native.sends.length, 1);
  assert.equal(h.native.state.postRequests.length, 1, 'even a deduplicating backend must see only one POST');
  failed(await h.request('send_private_msg', { ...params, message: 'different text' }), 'idempotency_conflict', 1400);
  failed(await h.request('send_group_msg', { group_id: group.group_id, message: params.message,
    idempotency_key: params.idempotency_key }), 'idempotency_conflict', 1400);
  await h.restart();
  await h.ready();
  // Do not list peers again: the mappings themselves must have survived.
  assert.deepEqual(ok(await h.request('send_private_msg', params)), receipt);
  assert.equal(h.native.state.postRequests.length, 1);
  assert.equal(h.native.sends.length, 1);
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: params.idempotency_key }));
  assert.equal(status.state, 'accepted'); assert.equal(status.message_id, receipt.message_id);
  assert.ok(h.native.state.keyLookups.includes(params.idempotency_key));
});

test('real universal WebSocket accepts actions and preserves echo independently of event frames', async t => {
  const h = await fixture(t);
  await h.ready();
  const { friend } = await h.mappings();
  const connection = await h.connect('/');
  const lifecycle = await connection.next(value => value.meta_event_type === 'lifecycle');
  assert.equal(lifecycle.self_id, ok(await h.request('get_login_info')).user_id);
  const reply = await connection.call('send_msg', { message_type: 'private', user_id: friend.user_id,
    message: 'WS synthetic text', idempotency_key: 'ws-key' }, { nested: ['echo', 1] });
  assert.deepEqual(reply.echo, { nested: ['echo', 1] });
  safeId(ok(reply).message_id);
  assert.equal(h.native.state.postRequests.length, 1);
  assert.equal(h.native.state.postRequests[0].threadId, 'wxid_friend');
  failed(await connection.call('send_private_msg', { user_id: friend.user_id,
    message: [{ type: 'image', data: { file: 'no.png' } }] }, 'unsupported'), 'unsupported_message_segment');
  assert.equal(h.native.state.postRequests.length, 1);
});

test('incoming private/group text commits before ACK and remains durable without an event consumer', async t => {
  const h = await fixture(t);
  await h.ready();
  const { friend, group } = await h.mappings();
  const commits = [];
  h.native.state.onAck = cursor => commits.push({ cursor, storedCursor: h.gateway.store.cursor,
    pending: h.gateway.store.pendingCount() });
  const privateEvent = await h.native.emit({ id: '90071992547409931234', body: 'private [CQ:literal] & text' });
  await h.ack(privateEvent);
  const groupEvent = await h.native.emit({ id: '90071992547409931235', threadId: 'group@chatroom',
    senderId: 'wxid_other', body: 'group fixture',
    mentions: { state: 'known', userIds: ['wxid_self'], self: true, all: false, source: 'msgsource.atuserlist' } });
  await h.ack(groupEvent);
  assert.deepEqual(commits.slice(0, 2), [
    { cursor: privateEvent.cursor, storedCursor: privateEvent.cursor, pending: 1 },
    { cursor: groupEvent.cursor, storedCursor: groupEvent.cursor, pending: 2 },
  ]);
  assert.equal(ok(await h.request('get_status')).wechat.pending_events, 2);
  // An API-only client is not a consumer and must not discard the outbox.
  const api = await h.connect('/api');
  assert.equal(ok(await api.call('get_status')).wechat.pending_events, 2);
  await api.close();
  const pending = h.gateway.store.pending();
  assert.equal(pending[0].event.user_id, friend.user_id);
  assert.equal(pending[1].event.group_id, group.group_id);
  const self = ok(await h.request('get_login_info'));
  await h.restart();
  await h.ready();
  assert.equal(h.gateway.store.cursor, groupEvent.cursor);
  assert.equal(h.gateway.store.pendingCount(), 2);
  assert.equal(h.native.state.streamRequests.at(-1), groupEvent.cursor);
  const eventSocket = await h.connect();
  await eventSocket.next(value => value.wechat?.native_message_id === '90071992547409931234');
  await eventSocket.next(value => value.wechat?.native_message_id === '90071992547409931235');
  await waitFor(() => h.gateway.store.pendingCount() === 0, 'outbox drained after socket write');
  const incoming = eventSocket.values.filter(value => value.post_type === 'message');
  assert.equal(incoming.length, 2);
  const [direct, room] = incoming;
  assert.equal(direct.self_id, self.user_id);
  assert.equal(direct.message_type, 'private');
  assert.equal(direct.sub_type, 'other');
  assert.equal(direct.user_id, friend.user_id);
  assert.equal(direct.raw_message, 'private &#91;CQ:literal&#93; &amp; text');
  assert.deepEqual(direct.message, [{ type: 'text', data: { text: 'private [CQ:literal] & text' } }]);
  assert.equal(direct.wechat.server_id, HUGE_SERVER_ID);
  assert.equal(room.message_type, 'group');
  assert.equal(room.group_id, group.group_id);
  assert.deepEqual(room.wechat.mentions, { state: 'known', userIds: ['wxid_self'], self: true, all: false, source: 'msgsource.atuserlist' });
  assert.equal(room.sender.user_id, room.user_id);
  assert.equal(ok(await h.request('get_msg', { message_id: direct.message_id })).wechat.native_message_id, '90071992547409931234');
  // The journal can repeat the exact last source event; a later sentinel gives
  // an ordered processing barrier, so duplicate assertions require no sleep.
  const lookupsBefore = h.native.state.messageLookups.filter(id => id === '90071992547409931235').length;
  h.native.replay(groupEvent);
  const sentinel = await h.native.emit({ body: 'dedup sentinel' });
  await h.ack(sentinel);
  await eventSocket.next(value => value.wechat?.native_message_id === sentinel.data.messageId);
  assert.equal(eventSocket.values.filter(value => value.wechat?.native_message_id === '90071992547409931235').length, 1);
  assert.equal(h.native.state.messageLookups.filter(id => id === '90071992547409931235').length, lookupsBefore);
  await waitFor(() => h.gateway.store.pendingCount() === 0, 'sentinel delivered');
  await h.restart();
  await h.ready();
  assert.equal(h.gateway.store.pendingCount(), 0);
  assert.equal(h.native.state.streamRequests.at(-1), sentinel.cursor);
});

test('SSE journal already populated at subscription is replayed and persisted', async t => {
  const native = await startFakeNative({ cursor: '90071992547409930000' });
  t.after(() => native.close());
  const event = await native.emit({ body: 'before gateway started' });
  const h = await fixture(t, {}, { nativeUrl: native.url });
  // This test deliberately uses the pre-existing native fixture, not h.native.
  await waitFor(() => native.acks.includes(event.cursor), 'pre-existing journal ACK');
  assert.equal(h.gateway.store.cursor, event.cursor);
  assert.equal(h.gateway.store.pendingCount(), 1);
  const socket = await h.connect();
  const received = await socket.next(value => value.post_type === 'message');
  assert.equal(received.wechat.native_message_id, event.data.messageId);
  assert.deepEqual(received.message, [{ type: 'text', data: { text: 'before gateway started' } }]);
});

test('outgoing, local_send, historical and recalled messages advance cursor without feedback events', async t => {
  const h = await fixture(t);
  await h.ready();
  const socket = await h.connect();
  await socket.next(value => value.meta_event_type === 'lifecycle');
  const ignored = [];
  ignored.push(await h.native.emit({ body: 'outgoing' }, { direction: 'outgoing' }));
  ignored.push(await h.native.emit({ body: 'local send' }, { origin: 'local_send' }));
  ignored.push(await h.native.emit({ body: 'history' }, { origin: 'history' }));
  ignored.push(await h.native.emit({ body: 'recalled', recall: true }));
  const sentinel = await h.native.emit({ body: 'live incoming barrier' });
  await h.ack(sentinel);
  await socket.next(value => value.wechat?.native_message_id === sentinel.data.messageId);
  assert.deepEqual(socket.values.filter(value => value.post_type === 'message').map(value => value.wechat.native_message_id), [sentinel.data.messageId]);
  assert.equal(socket.values.filter(value => value.post_type === 'notice').length, 0);
  for (const event of ignored) assert.ok(h.native.acks.includes(event.cursor));
  assert.equal(h.gateway.store.cursor, sentinel.cursor);
  assert.deepEqual(h.native.state.messageLookups, [ignored[3].data.messageId, sentinel.data.messageId]);
});

test('nontext and unknown direct senders produce explicit unsupported notices, not fabricated text', async t => {
  const h = await fixture(t);
  await h.ready();
  const image = await h.native.emit({ type: 3, body: null });
  const unknown = await h.native.emit({ senderId: 'wxid_unrelated', body: 'unknown sender' });
  await h.ack(unknown);
  assert.equal(h.gateway.store.pendingCount(), 2);
  const socket = await h.connect();
  const notice = await socket.next(value => value.wechat?.native_message_id === image.data.messageId);
  const unknownNotice = await socket.next(value => value.wechat?.native_message_id === unknown.data.messageId);
  assert.equal(notice.post_type, 'notice');
  assert.equal(notice.notice_type, 'wechat_unsupported_message');
  assert.equal(notice.wechat.reason, 'only_text_supported');
  assert.equal(notice.wechat.native_type, 3);
  assert.equal(Object.hasOwn(notice, 'message'), false);
  safeId(notice.message_id);
  assert.equal(unknownNotice.wechat.reason, 'unknown_direct_sender');
  failed(await h.request('get_msg', { message_id: notice.message_id }), 'unsupported_or_recalled_message', 1400);
  assert.equal(socket.values.filter(value => value.post_type === 'message').length, 0);
});

test('late streaming voice commits once without media and updates persist across restart without a second push', async t => {
  const h = await fixture(t);
  await h.ready();
  // The daemon's 90-second hold is represented by source timestamps, not a
  // ninety-second sleep or a gateway deadline. No media route is needed.
  const committed = await h.native.emit({ id: 'wxid_fixture_voice_message', type: 34, body: null, media: [],
    createdAt: '2026-01-02T03:02:35.000Z' });
  await h.ack(committed);
  assert.equal(h.gateway.store.pendingCount(), 1);
  const notice = h.gateway.store.pending()[0].event;
  assert.equal(notice.notice_type, 'wechat_unsupported_message');
  assert.equal(notice.wechat.native_type, 34);
  assert.equal(notice.wechat.reason, 'only_text_supported');
  const updated = await h.native.update(committed.data.messageId, { version: 'fixture-voice-v2' });
  await h.ack(updated);
  assert.equal(h.gateway.store.pendingCount(), 1);
  assert.equal(h.gateway.store.cursor, updated.cursor);
  await h.restart(); await h.ready();
  assert.equal(h.gateway.store.pendingCount(), 1);
  assert.equal((await h.gateway.client.message(committed.data.messageId)).version, 'fixture-voice-v2');
  const connection = await h.connect();
  await connection.next(value => value.wechat?.native_message_id === committed.data.messageId);
  const later = await h.native.update(committed.data.messageId, { version: 'fixture-voice-v3' });
  await h.ack(later);
  assert.equal(h.gateway.store.pendingCount(), 0);
  assert.equal(connection.values.filter(value => value.wechat?.native_message_id === committed.data.messageId).length, 1);
  assert.equal((await h.gateway.client.message(committed.data.messageId)).version, 'fixture-voice-v3');
});

test('voice encoded as OPUS_RAW, AMR or SILK retains the same unsupported notice and never fetches media', async t => {
  const h = await fixture(t); await h.ready();
  for (const header of ['#!OPUS_RAW_V1', '#!AMR', '#!SILK_V3']) {
    // NativeMessage.media is always empty. The encoding lives behind media
    // routes, which intentionally do not exist in this text-only fake server.
    const event = await h.native.emit({ type: 34, body: header, media: [] });
    await h.ack(event);
    const notice = h.gateway.store.pending().at(-1).event;
    assert.equal(notice.notice_type, 'wechat_unsupported_message');
    assert.equal(notice.wechat.native_type, 34);
    assert.equal(notice.wechat.reason, 'only_text_supported');
    assert.equal(Object.hasOwn(notice, 'message'), false);
  }
  assert.equal(h.gateway.store.pendingCount(), 3);
  assert.equal(h.gateway.status().good, true);
});

test('text updates do not push twice and get_msg reads the latest upstream version', async t => {
  const h = await fixture(t); await h.ready();
  const event = await h.native.emit({ body: 'fixture first version' }); await h.ack(event);
  const messageId = h.gateway.store.pending()[0].event.message_id;
  const updated = await h.native.update(event.data.messageId, { body: 'fixture latest version', version: 'v2' });
  await h.ack(updated);
  assert.equal(h.gateway.store.pendingCount(), 1);
  assert.equal(ok(await h.request('get_msg', { message_id: messageId })).message[0].data.text, 'fixture latest version');
});

test('group sender card uses nickname when roomDisplayName is empty or missing and degrades for unknown members', async t => {
  const h = await fixture(t); await h.ready();
  for (const card of ['', undefined, 'Fixture room card']) {
    const member = { id: 'wxid_other', username: 'wxid_other', nickname: 'Fixture member', roomDisplayName: card };
    h.native.state.members.set('group@chatroom:wxid_other', member);
    const event = await h.native.emit({ threadId: 'group@chatroom', senderId: 'wxid_other' }); await h.ack(event);
    const output = h.gateway.store.pending().at(-1).event;
    assert.equal(output.sender.nickname, member.nickname);
    assert.equal(output.sender.card, card || member.nickname);
    assert.equal(ok(await h.request('get_msg', { message_id: output.message_id })).sender.card, card || member.nickname);
  }
  h.native.state.members.clear();
  const unknown = await h.native.emit({ threadId: 'group@chatroom', senderId: 'wxid_other' }); await h.ack(unknown);
  assert.equal(h.gateway.store.pending().at(-1).event.sender.card, 'wxid_other');
});

for (const state of ['queued', 'submitting', 'running', 'accepted']) for (const action of ['send_private_msg', 'send_group_msg', 'send_msg']) test(`${action} returns 1504 at the deadline for ${state} and status queries succeed`, async t => {
  const h = await fixture(t, { sendState: state, projectionPending: state === 'accepted' }, { sendTimeoutMs: 100 }); await h.ready();
  const { friend, group } = await h.mappings();
  const key = 'fixture-pending-key';
  const target = action === 'send_group_msg' ? { group_id: group.group_id } : { user_id: friend.user_id };
  const params = { ...target, message: 'fixture delayed acceptance', idempotency_key: key };
  // Await the response while the daemon remains pending. The request helper's
  // independent timeout would fail if settlement still waited for a terminal state.
  pending(await h.request(action, params), key, state);
  assert.equal(h.gateway.store.send(key).state, 'inflight');
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: key }));
  assert.equal(status.state, 'inflight'); assert.equal(status.message_id, null);
  assert.equal(status.wechat.pending, true);
  h.native.sends[0].state = 'accepted';
  if (state === 'accepted') {
    const projected = await h.native.emit({ threadId: h.native.sends[0].destination, body: params.message }, { origin: 'local_send', direction: 'outgoing' });
    h.native.sends[0].localMessageId = projected.data.messageId;
  }
  const accepted = ok(await h.request('wechat_get_send_status', { idempotency_key: key }));
  assert.equal(accepted.state, 'accepted'); safeId(accepted.message_id);
  assert.equal(h.native.state.postRequests.length, 1);
});

test('a slow status poll cannot hold a pending action past its local wait budget', async t => {
  const h = await fixture(t, { sendState: 'queued' }, { sendTimeoutMs: 1000 }); await h.ready();
  const { friend } = await h.mappings();
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  h.native.state.onSendLookup = () => stalled;
  try {
    const response = await Promise.race([
      h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture slow read', idempotency_key: 'fixture-slow-poll' }),
      delay(2000).then(() => { throw new Error('Action exceeded the local wait budget'); }),
    ]);
    pending(response, 'fixture-slow-poll', 'queued');
    assert.ok(h.native.state.sendLookups.length > 0);
    assert.equal(h.gateway.store.send('fixture-slow-poll').state, 'inflight');
  } finally { release(); }
});

test('pending sends use HTTP 200 and preserve WebSocket echo with the signed-off 1504 result', async t => {
  const h = await fixture(t, { sendState: 'queued' }, { sendTimeoutMs: 100 }); await h.ready();
  const { friend } = await h.mappings();
  const params = { user_id: friend.user_id, message: 'fixture async transport', idempotency_key: 'fixture-async-http' };
  const response = await fetch(`${h.base()}/`, { method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'send_private_msg', params }), signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  pending(await response.json(), params.idempotency_key, 'queued');
  const socket = await h.connect('/api');
  const { echo, ...reply } = await socket.call('send_private_msg', { ...params, idempotency_key: 'fixture-async-ws' }, { fixture: 1 });
  assert.deepEqual(echo, { fixture: 1 });
  pending(reply, 'fixture-async-ws', 'queued');
});

test('an accepted send with a slow projection read returns 1504 at its deadline without needs_review', async t => {
  const h = await fixture(t, {}, { sendTimeoutMs: 100 }); await h.ready();
  const { friend } = await h.mappings();
  const read = h.gateway.client.message.bind(h.gateway.client);
  h.gateway.client.message = async (id, signal) => {
    await delay(1000, undefined, { signal });
    return read(id, signal);
  };
  const response = await Promise.race([
    h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture slow projection', idempotency_key: 'fixture-slow-projection' }),
    delay(500).then(() => { throw new Error('Projection read exceeded the local wait budget'); }),
  ]);
  pending(response, 'fixture-slow-projection', 'accepted');
  assert.equal(h.gateway.store.send('fixture-slow-projection').state, 'inflight');
});

for (const transfer of ['large-file', 'original-quality-video']) for (const terminal of ['failed', 'needs_review', 'cancelled']) test(`${transfer} upload returns 1504 at the deadline then status reports ${terminal} without resending`, async t => {
  const h = await fixture(t, {}, { sendTimeoutMs: 1000 }); await h.ready();
  const { friend } = await h.mappings();
  const key = `fixture-upload-${terminal}`;
  // Reconcile a previously persisted intent. Outbound files/video remain
  // unsupported; a read-only job response exercises the shared settlement path.
  const payload = { threadId: 'wxid_friend', text: 'fixture upload state' };
  const intent = await h.gateway.client.sendText(payload.threadId, payload.text, key);
  h.gateway.store.beginSend(key, payload); h.gateway.store.updateSend(key, { state: 'inflight' });
  Object.assign(h.native.sends[0], { kind: 'send', threadId: payload.threadId, state: 'running', phase: 'uploading',
    totalBytes: (transfer === 'large-file' ? 26 : 1) * 1024 * 1024, result: { cdnUploadFailure: { code: 'fixture-retry' } } });
  delete h.native.sends[0].destination;
  pending(await h.request('send_private_msg', { user_id: friend.user_id, message: payload.text, idempotency_key: key }), key, 'running');
  assert.ok(h.native.state.jobLookups.includes(intent.id), 'poll the media job before the deadline');
  assert.equal(h.gateway.store.send(key).state, 'inflight');
  h.native.sends[0].state = terminal;
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: key }));
  assert.equal(status.state, terminal); assert.equal(status.message_id, null);
  assert.equal(h.gateway.store.send(key).state, terminal);
  assert.equal(h.native.state.postRequests.length, 1);
});

for (const recovery of ['same-key retry after restart', 'read-only status lookup']) {
  test(`lost POST response: ${recovery} recovers acceptance without resending`, async t => {
    const h = await fixture(t, { dropSendResponse: true });
    await h.ready();
    const { friend } = await h.mappings();
    const params = { user_id: friend.user_id, message: 'response will be dropped', idempotency_key: 'lost-response' };
    const unknown = failed(await h.request('send_private_msg', params), 'The send outcome is unknown. Query wechat_get_send_status and review; do not resend.', 1504);
    assert.deepEqual(unknown, { message_id: null, idempotency_key: params.idempotency_key, state: 'needs_review', wechat_message_ids: [] });
    assert.equal(h.native.sends.length, 1, 'POST was stored before connection dropped');
    assert.equal(h.gateway.store.send(params.idempotency_key).state, 'needs_review');
    let receipt;
    if (recovery === 'same-key retry after restart') {
      await h.restart();
      await h.ready();
      receipt = ok(await h.request('send_private_msg', params));
    } else {
      const status = ok(await h.request('wechat_get_send_status', { idempotency_key: params.idempotency_key }));
      assert.equal(status.state, 'accepted');
      const { pending: isPending, ...wechat } = status.wechat;
      assert.equal(isPending, false);
      receipt = { message_id: status.message_id, wechat };
    }
    assert.equal(receipt.wechat.state, 'accepted');
    assert.equal(receipt.wechat.native_send_id, h.native.sends[0].id);
    assert.equal(receipt.wechat.recipient_delivery_confirmed, false);
    assert.equal(h.native.state.postRequests.length, 1);
    assert.deepEqual(h.native.state.keyLookups, [params.idempotency_key]);
    assert.deepEqual(ok(await h.request('send_private_msg', params)), receipt);
    assert.equal(h.native.state.postRequests.length, 1);
  });
}

test('needs_review remains explicit and repeated same-key attempts are read-only', async t => {
  const h = await fixture(t, { sendState: 'needs_review' });
  await h.ready();
  const { friend } = await h.mappings();
  const params = { user_id: friend.user_id, message: 'manual review', idempotency_key: 'review-key' };
  for (let i = 0; i < 2; i++) {
    const data = failed(await h.request('send_private_msg', params), 'The send outcome is unknown. Query wechat_get_send_status and review; do not resend.', 1504);
    assert.equal(data.state, 'needs_review');
  }
  assert.equal(h.native.state.postRequests.length, 1);
  assert.deepEqual(h.native.state.keyLookups, ['review-key']);
  assert.equal(h.gateway.store.send('review-key').state, 'needs_review');
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: 'review-key' }));
  assert.equal(status.state, 'needs_review'); assert.equal(status.message_id, null);
});

test('accepted send without a local projection is not claimed successful; status lookup can recover later', async t => {
  const h = await fixture(t, { projectionPending: true });
  await h.ready();
  const { friend } = await h.mappings();
  const params = { user_id: friend.user_id, message: 'projection pending', idempotency_key: 'projection-key' };
  pending(await h.request('send_private_msg', params), params.idempotency_key, 'accepted');
  assert.equal(h.native.state.postRequests.length, 1);
  assert.equal(h.gateway.store.send('projection-key').messageId, null);
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: 'projection-key' }));
  assert.equal(status.state, 'inflight'); assert.equal(status.wechat.pending, true);
  assert.equal(h.gateway.store.send('projection-key').state, 'inflight', 'known acceptance awaiting projection is not an unknown send');
  const projection = await h.native.emit({ body: params.message }, { origin: 'local_send', direction: 'outgoing' });
  h.native.sends[0].localMessageId = projection.data.messageId;
  await h.ack(projection);
  const receipt = ok(await h.request('wechat_get_send_status', { idempotency_key: 'projection-key' }));
  safeId(receipt.message_id);
  assert.equal(ok(await h.request('get_msg', { message_id: receipt.message_id })).wechat.native_message_id, projection.data.messageId);
  assert.equal(h.native.state.postRequests.length, 1);
  assert.equal(h.gateway.store.pendingCount(), 0, 'local projection is never echoed as incoming');
});

test('failed native sends are explicit failures, not accepted delivery', async t => {
  const h = await fixture(t, { sendState: 'failed' });
  await h.ready();
  const { friend } = await h.mappings();
  failed(await h.request('send_private_msg', { user_id: friend.user_id,
    message: 'native rejection', idempotency_key: 'failed-key' }), 'native_send_failed', 1500);
  assert.equal(h.gateway.store.send('failed-key').state, 'failed');
  assert.equal(h.native.state.postRequests.length, 1);
  const status = ok(await h.request('wechat_get_send_status', { idempotency_key: 'failed-key' }));
  assert.equal(status.state, 'failed'); assert.equal(status.message_id, null);
});

test('send status reads prepared records successfully and records failed upstream reads as needs_review', async t => {
  const h = await fixture(t); await h.ready();
  h.gateway.store.beginSend('fixture-status-record', { threadId: 'wxid_friend', text: 'fixture status record' });
  const prepared = ok(await h.request('wechat_get_send_status', { idempotency_key: 'fixture-status-record' }));
  assert.equal(prepared.state, 'prepared'); assert.equal(prepared.message_id, null);
  assert.equal(h.native.state.keyLookups.length, 0, 'a definitely-unsent record needs no upstream reconciliation');
  h.gateway.store.updateSend('fixture-status-record', { state: 'inflight' });
  const unknown = ok(await h.request('wechat_get_send_status', { idempotency_key: 'fixture-status-record' }));
  assert.equal(unknown.state, 'needs_review'); assert.equal(unknown.message_id, null);
  const { friend } = await h.mappings();
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: 'fixture status record',
    idempotency_key: 'fixture-status-record' }), 'The send outcome is unknown. Query wechat_get_send_status and review; do not resend.', 1504);
  assert.equal(h.native.state.postRequests.length, 0);
});

test('HTTP 410 SSE cursor gap halts intake and fails closed instead of resetting the cursor', async t => {
  const h = await fixture(t, { cursorExpired: true });
  await waitFor(() => h.gateway.status().wechat.last_error === 'event_cursor_expired', 'fatal SSE cursor gap');
  const status = ok(await h.request('get_status'));
  assert.equal(status.good, false);
  assert.equal(status.online, false);
  assert.equal(h.gateway.store.cursor, '0');
  const { friend } = await h.mappings();
  failed(await h.request('send_private_msg', { user_id: friend.user_id,
    message: 'must not send after gap', idempotency_key: 'gap-key' }), 'account_not_ready', 1503);
  assert.equal(h.native.state.postRequests.length, 0);
  assert.deepEqual(h.native.state.streamRequests, ['0']);
});

test('cursor gap on reconnect preserves existing progress and retained outbox', async t => {
  const h = await fixture(t);
  await h.ready();
  const event = await h.native.emit({ body: 'retain me across gap' });
  await h.ack(event);
  h.native.state.cursorExpired = true;
  h.native.disconnectStreams();
  await waitFor(() => h.gateway.status().wechat.last_error === 'event_cursor_expired', 'reconnect cursor gap');
  assert.equal(h.gateway.store.cursor, event.cursor);
  assert.equal(h.gateway.store.pendingCount(), 1);
  assert.equal(h.native.state.streamRequests.at(-1), event.cursor);
  assert.equal(ok(await h.request('get_status')).good, false);
});

for (const mutation of ['account', 'server']) {
  test(`${mutation} identity mutation prevents network sends and rebinding the existing database`, async t => {
    const h = await fixture(t);
    await h.ready();
    const { friend } = await h.mappings();
    if (mutation === 'account') h.native.state.account.ownUsername = 'wxid_different_account';
    else h.native.state.serverId = 'different-fixture-server';
    failed(await h.request('send_private_msg', { user_id: friend.user_id,
      message: 'must not escape binding', idempotency_key: 'identity-key' }), 'backend_identity_mismatch', 1500);
    assert.equal(h.native.state.postRequests.length, 0);
    const status = ok(await h.request('get_status'));
    assert.equal(status.good, false);
    assert.equal(status.online, false);
    assert.equal(status.wechat.last_error, 'backend_identity_mismatch');
    await h.gateway.close();
    await assert.rejects(startGateway(h.config, { log: () => {} }), { code: 'binding_mismatch' });
  });
}

test('full outbox withholds native ACK and resumes from the retained cursor after a consumer connects', async t => {
  const h = await fixture(t, {}, { maxPending: 1 });
  await h.ready();
  const first = await h.native.emit({ body: 'retained first' });
  await h.ack(first);
  const second = await h.native.emit({ body: 'backpressured second' });
  await waitFor(() => h.gateway.status().wechat.last_error === 'outbox_full', 'durable outbox backpressure');
  assert.equal(h.gateway.store.cursor, first.cursor);
  assert.equal(h.gateway.store.pendingCount(), 1);
  assert.equal(h.native.acks.includes(second.cursor), false, 'cannot ACK an unpersisted event');
  const socket = await h.connect();
  await socket.next(value => value.wechat?.native_message_id === first.data.messageId);
  await h.ack(second);
  await socket.next(value => value.wechat?.native_message_id === second.data.messageId);
  await waitFor(() => h.gateway.store.pendingCount() === 0, 'backpressured outbox drained');
  assert.deepEqual(socket.values.filter(value => value.post_type === 'message').map(value => value.wechat.native_message_id),
    [first.data.messageId, second.data.messageId]);
  assert.equal(h.gateway.store.cursor, second.cursor);
  assert.ok(h.native.state.streamRequests.includes(first.cursor));
});

test('message/event thread identity mismatch halts intake before ACK or publication', async t => {
  const h = await fixture(t);
  await h.ready();
  // Emit before intake fetches the projection, then alter only the projected
  // thread: the event itself must still name the original committed thread.
  const event = await h.native.emit({ body: 'mismatched projection' });
  h.native.state.messages.get(event.data.messageId).threadId = 'unrelated@chatroom';
  await waitFor(() => h.gateway.status().wechat.last_error === 'backend_identity_mismatch', 'projection identity halt');
  assert.equal(h.gateway.status().good, false);
  assert.equal(h.gateway.store.cursor, '0');
  assert.equal(h.gateway.store.pendingCount(), 0);
  assert.equal(h.native.acks.includes(event.cursor), false);
});

test('offline account cannot send and reports online false without inventing a successful send', async t => {
  const h = await fixture(t, { account: { id: 'account', ownUsername: 'wxid_self', authenticated: false, connection: 'offline' } });
  await h.ready();
  const { friend } = await h.mappings();
  const status = ok(await h.request('get_status'));
  assert.equal(status.online, false);
  failed(await h.request('send_private_msg', { user_id: friend.user_id,
    message: 'not online', idempotency_key: 'offline-key' }), 'account_not_ready', 1503);
  assert.equal(h.native.state.postRequests.length, 0);
  failed(await h.request('wechat_get_send_status', { idempotency_key: 'nonexistent-key' }), 'send_not_found', 1404);
});

test('upstream key conflicts remain terminal across send, status and restart', async t => {
  const h = await fixture(t); await h.ready();
  const { friend } = await h.mappings();
  await h.gateway.client.sendText('wxid_friend', 'another consumer message', 'foreign-key');
  const params = { user_id: friend.user_id, message: 'my different message', idempotency_key: 'foreign-key' };
  failed(await h.request('send_private_msg', params), 'idempotency_conflict', 1400);
  failed(await h.request('send_private_msg', params), 'idempotency_conflict', 1400);
  assert.equal(ok(await h.request('wechat_get_send_status', { idempotency_key: 'foreign-key' })).state, 'conflict');
  await h.restart(); await h.ready();
  failed(await h.request('send_private_msg', params), 'idempotency_conflict', 1400);
  assert.equal(h.native.sends.length, 1);
});

test('definitely-unsent prepared intents can be explicitly retried once after offline/restart', async t => {
  const h = await fixture(t); await h.ready();
  const { friend } = await h.mappings();
  h.native.state.account.connection = 'disconnected';
  const params = { user_id: friend.user_id, message: 'retry after online', idempotency_key: 'offline-key' };
  failed(await h.request('send_private_msg', params), 'account_not_ready', 1503);
  assert.equal(h.gateway.store.send('offline-key').state, 'prepared');
  assert.equal(h.native.state.postRequests.length, 0);
  h.native.state.account.connection = 'online';
  await h.restart(); await h.ready();
  ok(await h.request('send_private_msg', params));
  ok(await h.request('send_private_msg', params));
  assert.equal(h.native.state.postRequests.length, 1);
});

test('a transient monitor failure recovers without reconnecting the SSE stream', async t => {
  const h = await fixture(t, {}, { statusIntervalMs: 30 }); await h.ready();
  const { friend } = await h.mappings();
  const streamCount = h.native.state.streamRequests.length;
  h.native.state.statusFailures = 1;
  await waitFor(() => !h.gateway.status().good, 'monitor failure');
  await waitFor(() => h.gateway.status().good, 'monitor recovery');
  assert.equal(h.native.state.streamRequests.length, streamCount);
  ok(await h.request('send_private_msg', { user_id: friend.user_id, message: 'after recovery' }));
});

test('an invalid native URL does not leak a database ownership lock', async t => {
  const h = await fixture(t); await h.ready();
  await h.gateway.close();
  await assert.rejects(startGateway({ ...h.config, nativeUrl: 'http://non-loopback.invalid/' }), /Native API/);
  await h.restart(); await h.ready();
  assert.equal(h.gateway.status().good, true);
});

test('accepted lookup must match the projected outgoing text, not merely its destination', async t => {
  const h = await fixture(t); await h.ready();
  const { friend } = await h.mappings();
  await h.gateway.client.sendText('wxid_friend', 'external text', 'uncertain-foreign');
  h.gateway.store.beginSend('uncertain-foreign', { threadId: 'wxid_friend', text: 'expected text' });
  h.gateway.store.updateSend('uncertain-foreign', { state: 'inflight' });
  failed(await h.request('send_private_msg', { user_id: friend.user_id, message: 'expected text', idempotency_key: 'uncertain-foreign' }), 'The send outcome is unknown. Query wechat_get_send_status and review; do not resend.', 1504);
  assert.equal(h.native.state.postRequests.length, 1);
});

test('an initial cursor only seeds fresh progress and does not break later restart', async t => {
  const h = await fixture(t, { cursor: '5' }, { initialCursor: '5' }); await h.ready();
  assert.equal(h.gateway.store.cursor, '5');
  const event = await h.native.emit({ body: 'after chosen initial cursor' });
  await h.ack(event); assert.equal(h.gateway.store.cursor, '6');
  await h.restart(); await h.ready();
  assert.equal(h.gateway.store.cursor, '6');
});

for (const filter of [{ chat: true, other: false }, { chat: false, other: true }, { chat: false, other: false }]) {
  test(`global category filter ${JSON.stringify(filter)} persists cursor before ACK and preserves surviving event identity`, async t => {
    const h = await fixture(t, {}, { messageFilter: filter });
    await h.ready();
    h.native.state.contacts.push({ id: 'legacy-business', classification: { category: 'business' } });
    h.native.state.onAck = cursor => { assert.equal(h.gateway.store.cursor, cursor, 'cursor durable before native ACK'); };
    const socket = await h.connect('/');
    await socket.next(value => value.meta_event_type === 'lifecycle');
    const emitted = [];
    for (const [threadId, category] of [['wxid_friend', 'chat'], ['group@chatroom', 'chat'], ['gh_synthetic', 'other'], ['newsapp', 'other'], ['legacy-business', 'other']]) {
      const event = await h.native.emit({ threadId, senderId: threadId === 'group@chatroom' ? 'wxid_friend' : threadId });
      emitted.push({ event, category }); await h.ack(event);
    }
    const expected = emitted.filter(item => filter[item.category]);
    for (const { event } of expected) {
      const value = await socket.next(value => value.wechat?.native_message_id === event.data.messageId);
      assert.equal(value.sender.nickname, event.data.threadId === 'group@chatroom' ? 'wxid_friend' : event.data.threadId);
      assert.ok(Number.isSafeInteger(value.user_id));
      assert.equal(value.sender.user_id, value.user_id);
      assert.equal(Object.hasOwn(value, 'category'), false);
    }
    // ACK is emitted only after the entire ordered intake/persistence decision;
    // transport may finish a frame a little later, so use a response barrier.
    await socket.call('get_status');
    assert.deepEqual(socket.values.filter(v => v.post_type === 'message').map(v => v.wechat.native_message_id), expected.map(item => item.event.data.messageId));
    assert.equal(h.gateway.store.cursor, emitted.at(-1).event.cursor);
    assert.equal(h.gateway.store.stats().mappedMessages, expected.length);
    assert.equal(h.native.sends.length, 0);
    await h.restart(); await h.ready();
    assert.equal(h.gateway.store.cursor, emitted.at(-1).event.cursor);
  });
}

test('global filter also gates unsupported-message notices while preserving default behavior', async t => {
  const h = await fixture(t, {}, { messageFilter: { chat: true, other: false } });
  await h.ready();
  const excluded = await h.native.emit({ threadId: 'gh_fixture', senderId: 'gh_fixture', type: 49 });
  await h.ack(excluded); assert.equal(h.gateway.store.pendingCount(), 0);
  const included = await h.native.emit({ type: 3, body: null }); await h.ack(included);
  assert.equal(h.gateway.store.pendingCount(), 1);
  const socket = await h.connect();
  const notice = await socket.next(v => v.wechat?.native_message_id === included.data.messageId);
  assert.equal(notice.notice_type, 'wechat_unsupported_message'); assert.equal(notice.wechat.native_type, 3);
});

test('classification lookup outage retries intake without early cursor/ACK or excluded message allocation', async t => {
  const h = await fixture(t, { contactFailures: 1, contacts: [{ id: 'legacy-business', classification: { category: 'business' } }] }, { messageFilter: { chat: true, other: false } });
  await h.ready();
  h.native.state.onAck = cursor => { assert.equal(h.gateway.store.cursor, cursor); };
  const excluded = await h.native.emit({ threadId: 'legacy-business', senderId: 'legacy-business' });
  await h.ack(excluded);
  assert.ok(h.native.state.messageLookups.filter(id => id === excluded.data.messageId).length >= 2);
  assert.equal(h.gateway.store.pendingCount(), 0); assert.equal(h.gateway.store.stats().mappedMessages, 0);
  const sentinel = await h.native.emit(); await h.ack(sentinel); assert.equal(h.gateway.store.pendingCount(), 1);
});

test('invalid global message filter is rejected before acquiring native/storage resources', async () => {
  await assert.rejects(startGateway({ messageFilter: { chat: 'yes' } }), { code: 'invalid_settings' });
});
