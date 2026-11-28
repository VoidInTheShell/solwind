import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { once } from 'node:events';
import { Store } from '../src/store/sqlite.ts';
import { startTransports } from '../src/transport/endpoints.ts';
import { startGateway } from '../src/runtime/gateway.ts';
import { startFakeNative } from './fake-native.ts';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'onebot-metrics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('durable dashboard counts are exact and contain no identifiers or payloads', t => {
  const path = join(directory(t), 'gateway.sqlite');
  let store = new Store({ path });
  t.after(() => store.close());
  assert.deepEqual(store.stats(), {
    cursor: '0', pendingEvents: 0, mappedUsers: 0, mappedGroups: 0, mappedMessages: 0,
    sendIntents: 0, sendStates: { prepared: 0, inflight: 0, accepted: 0, needs_review: 0,
      conflict: 0, failed: 0, cancelled: 0, other: 0 },
  });
  store.peer('user', 'private-user-id');
  store.peer('group', 'private-group-id');
  store.message('private-message-id');
  store.acceptEvent('9007199254740993123', { text: 'private-event-body' });
  for (const state of ['prepared', 'inflight', 'accepted', 'needs_review', 'conflict', 'failed', 'cancelled', 'custom-state']) {
    store.beginSend(`private-key-${state}`, { text: 'private-send-body' });
    store.updateSend(`private-key-${state}`, { state });
  }
  const stats = store.stats();
  assert.equal(stats.cursor, '9007199254740993123');
  assert.equal(stats.pendingEvents, 1);
  assert.equal(stats.mappedUsers, 1);
  assert.equal(stats.mappedGroups, 1);
  assert.equal(stats.mappedMessages, 1);
  assert.equal(stats.sendIntents, 8);
  assert.ok(Object.values(stats.sendStates).every(value => value === 1));
  assert.ok(!JSON.stringify(stats).includes('private-'));
  assert.ok(!JSON.stringify(stats).includes('custom-state'));
  stats.sendStates.accepted = 900;
  assert.equal(store.stats().sendStates.accepted, 1);
  store.close();
  store = new Store({ path });
  assert.equal(store.stats().sendIntents, 8);
  store.delivered(store.pending()[0].id);
  assert.equal(store.stats().pendingEvents, 0);
});

test('transport inspection uses real active socket and listener state', async t => {
  const transport = await startTransports({ config: { host: '127.0.0.1', port: 0, accessToken: 'private-token' },
    selfId: 1, status: () => ({ online: false }), dispatch: async () => ({ status: 'ok' }) });
  t.after(() => transport.close());
  assert.deepEqual(transport.inspect(), { listening: true, inboundConnections: 0,
    eventConnections: 0, reverseState: 'disabled', activeActions: 0, activeHttpRequests: 0 });
  const ws = new WebSocket(`ws://127.0.0.1:${transport.address().port}/api`, {
    headers: { Authorization: 'Bearer private-token' },
  });
  t.after(() => ws.terminate());
  await once(ws, 'open');
  assert.equal(transport.inspect().inboundConnections, 1);
  assert.equal(transport.inspect().eventConnections, 0);
  assert.ok(!JSON.stringify(transport.inspect()).includes('private-token'));
  const close = once(ws, 'close');
  ws.close();
  await close;
  await transport.close();
  assert.equal(transport.inspect().listening, false);
  assert.equal(transport.inspect().inboundConnections, 0);
});

test('gateway inspection composes real counts without expanding OneBot status or leaking secrets', async t => {
  const fake = await startFakeNative();
  t.after(() => fake.close());
  const gateway = await startGateway({ nativeUrl: fake.url, nativeToken: 'fixture-native-token',
    accountId: fake.accountId, databasePath: join(directory(t), 'gateway.sqlite'),
    requestTimeoutMs: 1000, maxPending: 100, initialCursor: null,
    transports: { host: '127.0.0.1', port: 0, accessToken: 'private-onebot-token' } }, { log: () => {} });
  t.after(() => gateway.close());
  const info = gateway.inspect();
  assert.ok(Number.isFinite(Date.parse(info.startedAt)));
  assert.equal(info.closed, false);
  assert.equal(info.halted, null);
  assert.equal(info.storage.mappedUsers, 1);
  assert.equal(info.transport.listening, true);
  for (const secret of ['fixture-native-token', 'private-onebot-token', fake.ownUsername, fake.url]) {
    assert.ok(!JSON.stringify(info).includes(secret));
  }
  assert.deepEqual(Object.keys(gateway.status()).sort(), ['good', 'online', 'wechat']);
  await gateway.close();
  assert.equal(gateway.inspect().closed, true);
  assert.equal(gateway.inspect().storage, null);
});
