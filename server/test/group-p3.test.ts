import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextEventConverter } from '../src/inbound/converter.ts';
import { waitFor } from './support/wait-for.ts';
import { OneBotDispatcher } from '../src/actions/onebot.ts';
import { NativeClient } from '../src/native/client.ts';
import { ContractNative } from '../src/native/port.ts';
import { Intake } from '../src/pipeline/intake.ts';
import { ContractStore } from '../src/store/contract-store.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureAccountId, fixtureGroupId, fixturePeerId, fixtureSelfId } from './support/fake-agent-wechat/fixtures.ts';
import { endpoint, memoryStore } from './support/onebot/fakes.ts';
import type { ActionRequest } from '../src/contract/onebot.ts';
import type { KnownNativeEvent } from '../src/contract/native.ts';
import { friendRequestFlag } from '../src/message/friend-request.ts';

const binding = { serverId: 'fixture_server', accountId: fixtureAccountId, ownUsername: fixtureSelfId };
const request = { id: 'fixture_request', peerId: fixturePeerId, version: 'fixture-version/2', actionable: true, attention: true, direction: 'incoming', displayName: 'Fixture', message: 'Fixture verification', history: [], isContact: false, state: 'request_received', updatedAt: 1 };
async function setup(t: test.TestContext, admin = true, timeout = 5000) {
  const fake = await createFakeAgentWechat({ token: 'fixture_token', tokens: { fixture_token: admin ? ['read', 'admin'] : ['read'] } });
  t.after(() => fake.close());
  fake.control.seed({ groups: [{ id: fixtureGroupId }], members: { [fixtureGroupId]: [{ id: fixturePeerId }, { id: fixtureSelfId }] }, contactRequests: [request] });
  const native = new ContractNative(new NativeClient(fake));
  const memory = memoryStore(), ep = endpoint();
  ep.policy.actions.groupAdmin = true; ep.policy.actions.friendRequest = true;
  const dispatcher = new OneBotDispatcher({ native, store: memory.store, binding, endpoint: () => ep, panelEndpoint: ep, sendTimeoutMs: 5, requestTimeoutMs: timeout });
  const group_id = memory.store.peer('group', fixtureGroupId).num, user_id = memory.store.peer('user', fixturePeerId).num;
  const invoke = (req: ActionRequest) => dispatcher.invoke(req, { kind: 'endpoint', endpointId: ep.id });
  return { fake, native, ...memory, ep, dispatcher, group_id, user_id, invoke };
}
const names = ['set_group_name', 'set_group_leave', 'set_group_kick', 'set_group_card', 'set_friend_add_request'] as const;
function action(h: Awaited<ReturnType<typeof setup>>, name: typeof names[number]): ActionRequest {
  switch (name) {
    case 'set_group_name': return { action: name, params: { group_id: h.group_id, group_name: 'Fixture renamed' } };
    case 'set_group_leave': return { action: name, params: { group_id: h.group_id } };
    case 'set_group_kick': return { action: name, params: { group_id: h.group_id, user_id: h.user_id } };
    case 'set_group_card': return { action: name, params: { group_id: h.group_id, card: 'Fixture card' } };
    case 'set_friend_add_request': return { action: name, params: { flag: friendRequestFlag(request.id, request.version) } };
  }
}
async function settle(h: Awaited<ReturnType<typeof setup>>, state: string) {
  await waitFor(() => h.fake.control.snapshot().operations.length > 0, 'fake received mutation');
  h.fake.control.driveOperation(h.fake.control.snapshot().operations[0].id, state);
}
for (const name of names) {
  test(`${name}: policy and admin scope, success, failure and pending deadline`, async t => {
    await t.test('policy off and deny list prevent submission', async t => {
      const h = await setup(t); h.ep.policy.actions.groupAdmin = false; h.ep.policy.actions.friendRequest = false;
      assert.equal((await h.invoke(action(h, name))).retcode, 1403); assert.equal(h.fake.control.snapshot().operations.length, 0);
      h.ep.policy.actions.groupAdmin = true; h.ep.policy.actions.friendRequest = true; h.ep.policy.actions.deny.push(name);
      assert.equal((await h.invoke(action(h, name))).retcode, 1403);
    });
    await t.test('missing upstream admin scope', async t => {
      const h = await setup(t, false); const result = await h.invoke(action(h, name));
      assert.equal(result.retcode, 1403); assert.match(result.message, /admin scope/);
    });
    for (const state of ['succeeded', 'failed']) await t.test(state, async t => {
      const h = await setup(t), result = h.invoke(action(h, name)); await settle(h, state);
      assert.equal((await result).retcode, state === 'succeeded' ? 0 : 1500);
      assert.equal(h.fake.control.snapshot().operations.length, 1);
      if (state === 'succeeded') {
        const group = await h.native.group(fixtureGroupId);
        if (name === 'set_group_name') assert.equal(group.name, 'Fixture renamed');
        if (name === 'set_group_leave') assert.equal(group.isInGroup, false);
        if (name === 'set_group_card') assert.equal(group.myDisplayName, 'Fixture card');
      }
    });
    await t.test('pending timeout submits once', async t => {
      const h = await setup(t, true, 1000), result = await h.invoke(action(h, name));
      assert.equal(result.status, 'failed'); assert.equal(result.retcode, 1504); assert.match(result.message, /do not retry/);
      assert.equal(h.fake.control.snapshot().operations.length, 1);
    });
  });
}
test('unsupported semantics and invalid friend flags never mutate; capabilities respect switches', async t => {
  const h = await setup(t);
  for (const req of [
    { action: 'set_group_card', params: { group_id: h.group_id, user_id: h.user_id, card: 'Fixture' } },
    { action: 'set_group_leave', params: { group_id: h.group_id, is_dismiss: true } },
    { action: 'set_group_kick', params: { group_id: h.group_id, user_id: h.user_id, reject_add_request: true } },
    { action: 'set_friend_add_request', params: { flag: 'invalid' } },
    { action: 'set_friend_add_request', params: { flag: friendRequestFlag(request.id, request.version), approve: false } },
  ] as ActionRequest[]) assert.equal((await h.invoke(req)).status, 'failed');
  assert.equal(h.fake.control.snapshot().operations.length, 0);
  const caps = () => h.invoke({ action: 'wechat_get_capabilities', params: {} });
  assert.ok((await caps()).data.actions.includes('set_group_name'));
  h.ep.policy.actions.groupAdmin = false; h.ep.policy.actions.friendRequest = false;
  assert.ok(!(await caps()).data.actions.includes('set_group_name'));
  assert.ok(!(await caps()).data.actions.includes('set_friend_add_request'));
});
test('friend request intake emits versioned flag and approval round trips; stale versions fail', async t => {
  const h = await setup(t), dir = mkdtempSync(join(tmpdir(), 'solwind-p3-')), store = new ContractStore({ path: join(dir, 'store.sqlite') });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.bind(binding); h.ep.enabled = true; h.ep.outbox = { maxMB: 1, onFull: 'drop_oldest', whileDisabled: 'skip' };
  const converter = new TextEventConverter(h.native, store, binding);
  // Use the real intake/store to prove the new event kind is recognized and durably delivered.
  const intake = new Intake({ dbId: 'fixture', store, native: h.native, converter, endpoints: () => [h.ep], newestCursor: async () => '0', stream: async function* () {}, reconnectBackoffMs: [1] });
  const event: KnownNativeEvent<'friend_request.updated'> = { kind: 'friend_request.updated', cursor: '1', createdAt: '2026-01-01T00:00:00Z', data: { requestId: request.id } };
  await intake.accept(event);
  const emitted = JSON.parse(store.pending(h.ep.id, 1)[0].payload);
  assert.equal(emitted.post_type, 'request'); assert.equal(emitted.request_type, 'friend'); assert.equal(emitted.comment, request.message);
  const approval = h.invoke({ action: 'set_friend_add_request', params: { flag: emitted.flag } }); await settle(h, 'succeeded');
  assert.equal((await approval).retcode, 0); assert.equal((await h.native.contactRequest(request.id)).actionable, false);
  const body = h.fake.requests.find(r => r.path.endsWith('/accept'))?.body;
  assert.equal(body.expectedVersion, request.version);
  h.fake.control.seed({ contactRequests: [{ ...request, version: 'fixture-new-version' }] });
  assert.equal((await h.invoke({ action: 'set_friend_add_request', params: { flag: emitted.flag } })).wording, 'stale_contact_request');
  for (const patch of [{ direction: 'outgoing' }, { actionable: false }]) {
    h.fake.control.seed({ contactRequests: [{ ...request, ...patch }] });
    assert.deepEqual(converter.convert(await converter.prepare(event), h.ep), []);
  }
});
test('mapped friend/group recalls, server-only recalls and unknown IDs never allocate messages', async t => {
  const h = await setup(t);
  for (const group of [false, true]) {
    const id = group ? 'fixture_group_message' : 'fixture_private_message', threadId = group ? fixtureGroupId : fixturePeerId;
    const serverId = group ? '18446744073709551002' : '18446744073709551001';
    h.fake.control.seed({ messages: [{ id, threadId, senderId: fixturePeerId, serverId }] });
    const row = h.store.message(binding.accountId, id, { threadId, serverId });
    for (const messageId of [id, undefined]) {
      const event: KnownNativeEvent<'message.recalled'> = { kind: 'message.recalled', cursor: '2', createdAt: '2026-01-01T00:00:00Z', data: { messageId, threadId, serverId, observedAt: '', origin: 'live' } };
      const converted = h.dispatcher.converter.convert(await h.dispatcher.converter.prepare(event), h.ep)[0];
      assert.equal(converted.post_type, 'notice'); assert.equal(converted.notice_type, group ? 'group_recall' : 'friend_recall');
      assert.equal(converted.message_id, row.num); assert.equal(converted.user_id, h.user_id);
      if (group) assert.equal(converted.operator_id, h.user_id);
    }
  }
  const before = h.messages.length;
  const unknown: KnownNativeEvent<'message.recalled'> = { kind: 'message.recalled', cursor: '3', createdAt: '2026-01-01T00:00:00Z', data: { messageId: 'fixture_unmapped', threadId: fixturePeerId, serverId: '999', observedAt: '', origin: 'live' } };
  assert.deepEqual(h.dispatcher.converter.convert(await h.dispatcher.converter.prepare(unknown), h.ep), []);
  assert.equal(h.messages.length, before);
  assert.deepEqual(h.dispatcher.converter.convert(await h.dispatcher.converter.prepare({ ...unknown, kind: 'group.updated', data: { groupId: fixtureGroupId } }), h.ep), []);
});

for (const phase of ['submit', 'poll'] as const) test(`operation deadline bounds a hung ${phase} request without resubmission`, async t => {
  const h = await setup(t, true, 1000);
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let entered = false;
  // Hold the contract port unresolved until after the caller's deadline, independent of CPU speed.
  if (phase === 'submit') {
    const rename = h.native.renameGroup.bind(h.native);
    h.native.renameGroup = async (...args) => {
      const operation = await rename(...args); entered = true;
      await release.promise; return operation;
    };
  } else {
    const poll = h.native.operation.bind(h.native);
    h.native.operation = async (...args) => {
      const operation = await poll(...args); entered = true;
      await release.promise; return operation;
    };
  }
  const pending = h.invoke(action(h, 'set_group_name'));
  await waitFor(() => entered, 'hung operation request entered');
  assert.equal((await pending).retcode, 1504, 'returns while the upstream request remains unresolved');
  release.resolve();
  assert.equal(h.fake.requests.filter(r => r.method === 'PATCH').length, 1);
});

test('own explicit card ID succeeds and group recall uses a supplied operator and endpoint filtering', async t => {
  const h = await setup(t), self = h.store.peer('user', fixtureSelfId).num;
  const changing = h.invoke({ action: 'set_group_card', params: { group_id: h.group_id, user_id: self, card: '' } });
  await settle(h, 'succeeded'); assert.equal((await changing).retcode, 0);
  h.fake.control.seed({ messages: [{ id: 'fixture_recall', threadId: fixtureGroupId, senderId: fixturePeerId }] });
  h.store.message(binding.accountId, 'fixture_recall', { threadId: fixtureGroupId });
  const event: KnownNativeEvent<'message.recalled'> = { kind: 'message.recalled', cursor: '4', createdAt: '2026-01-01T00:00:00Z', data: { messageId: 'fixture_recall', threadId: fixtureGroupId, serverId: '123', observedAt: '', origin: 'live', operatorId: fixtureSelfId } };
  const prepared = await h.dispatcher.converter.prepare(event);
  assert.equal(h.dispatcher.converter.convert(prepared, h.ep)[0].operator_id, self);
  h.ep.policy.inbound.groupMode = 'none'; assert.deepEqual(h.dispatcher.converter.convert(prepared, h.ep), []);
});

test('a recall notice is still produced when upstream no longer returns the original message', async t => {
  const h = await setup(t);
  // Mapped earlier, but the upstream message read now fails (e.g. 410 message_recalled / gone).
  const mapped = h.store.message(binding.accountId, 'fixture_gone', { threadId: fixtureGroupId });
  const event: KnownNativeEvent<'message.recalled'> = { kind: 'message.recalled', cursor: '5', createdAt: '2026-01-01T00:00:00Z', data: { messageId: 'fixture_gone', threadId: fixtureGroupId, serverId: '124', observedAt: '', origin: 'live', operatorId: fixturePeerId } };
  const prepared = await h.dispatcher.converter.prepare(event);
  const [notice] = h.dispatcher.converter.convert(prepared, h.ep);
  assert.equal(notice?.notice_type, 'group_recall');
  assert.equal(notice?.message_id, mapped.num);
  assert.equal(notice?.operator_id, h.store.peer('user', fixturePeerId).num);
});
