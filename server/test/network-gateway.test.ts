import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startGateway } from '../src/runtime/gateway.ts';
import { settingsToGateway, validateSettings } from '../src/config/legacy.ts';
import { startFakeNative } from './fake-native.ts';

const TOKEN = 'network-fixture-access-token';
async function until(read) {
  const deadline = Date.now() + 4000;
  while (!read()) { if (Date.now() > deadline) assert.fail('Expected observable gateway progress'); await delay(5); }
}

test('canonical gateway starts with no consumer, preserves pending outbox, then publishes through new topology', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'network-gateway-'));
  const native = await startFakeNative(); let gateway;
  t.after(async () => { await gateway?.close(); await native.close(); await rm(dir, { recursive: true, force: true }); });
  const settings = validateSettings({ native: { url: native.url, token: 'fixture-native-token', accountId: native.accountId },
    gateway: { databasePath: 'gateway.sqlite', statusIntervalMs: 1000 }, onebot: { networks: {} } }, { dataRoot: dir });
  gateway = await startGateway(settingsToGateway(settings, { dataRoot: dir }), { log: () => {} });
  assert.equal(gateway.address(), null);
  await until(() => native.state.streams.size === 1);
  const emitted = await native.emit({ body: 'isolated synthetic text' });
  await until(() => native.acks.includes(emitted.cursor));
  assert.equal(gateway.store.pendingCount(), 1);
  const cursor = gateway.store.cursor;
  await gateway.close();
  settings.onebot.networks.httpServers = [{ id: 'first', name: 'first', host: '127.0.0.1', port: 0,
    accessToken: TOKEN, enableWebSocket: true, messageFormat: 'string' }];
  gateway = await startGateway(settingsToGateway(settings, { dataRoot: dir, allowEphemeralPorts: true }), { log: () => {} });
  const messages = [];
  const ws = new WebSocket(`ws://127.0.0.1:${gateway.address().port}/event`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  t.after(() => ws.terminate()); ws.on('error', () => {}); ws.on('message', data => messages.push(JSON.parse(data)));
  await once(ws, 'open');
  await until(() => messages.some(m => m.post_type === 'message'));
  assert.equal(messages.find(m => m.post_type === 'message').message, 'isolated synthetic text');
  await until(() => gateway.store.pendingCount() === 0);
  assert.equal(gateway.store.cursor, cursor);
  assert.equal(gateway.inspect().transport.networks[0].id, 'first');
});
