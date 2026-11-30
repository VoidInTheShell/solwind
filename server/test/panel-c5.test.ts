import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startPanel } from '../src/panel/server.ts';
import type { PanelOptions } from '../src/panel/server.ts';
import { ConfigStore } from '../src/config/store.ts';
import { startSolwind } from '../src/runtime/solwind.ts';
import { startBundledNative } from '../src/runtime/bundled-native.ts';
import type { NativePort } from '../src/contract/native.ts';
import type { Message } from '../src/contract/panel-api.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureGroupId, fixturePeerId, fixturePng, fixtureSelfId } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown, name: string) {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out: ' + name);
}

async function stateStream(base: string, cookie: string) {
  const abort = new AbortController();
  const response = await fetch(base + '/api/state/stream', { headers: { Cookie: cookie }, signal: abort.signal });
  assert.equal(response.status, 200);
  const frames: { event: string; data: unknown }[] = [];
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) frames.push({ event, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  return { frames, messages: () => frames.filter(f => f.event === 'message').map(f => f.data as Message), close: () => abort.abort() };
}

test('avatar route: cached image with ETag/304, misses fall back with one upstream refresh in group context', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c5-avatar-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const loads: string[] = [], refreshes: [string, string | undefined][] = [];
  const options: PanelOptions = { dataDir: dir, config: new ConfigStore({ dataDir: dir }), native: {} as NativePort, host: '127.0.0.1', port: 0, bootstrapToken: 'fixture_bootstrap_token',
    dispatcher: { invoke: async () => ({ status: 'ok', retcode: 0, data: {}, echo: null }) },
    store: { configurePanelMessages: () => {}, recordPanelMessage: () => {}, panelMessages: () => [], panelMessage: () => undefined, panelMessageEvent: () => null, peer: (_kind, native) => ({ kind: 'user', native, num: 1234567890, first_seen: '' }), endpointLogs: () => ({ items: [], total: 0 }), sendIntents: () => ({ items: [], total: 0 }), deliveries: () => [], conversations: () => [], setConversation: () => {}, reviewSend: () => {} },
    runtime: { state: async () => ({ account: null, session: null, daemon: { kind: 'ready' }, login: null }), restart: async () => {}, skipToLatest: async () => {},
      avatar: async id => { loads.push(id!); if (id === 'wxid_fixture_missing') throw Object.assign(new Error('not cached'), { status: 404 }); return { bytes: fixturePng, contentType: 'image/png' }; },
      refreshAvatar: async (id, room) => { refreshes.push([id, room]); } },
    metrics: () => ({ inbound24h: 0, forwarded24h: 0, filtered24h: 0, outbound24h: 0, needsReview: 0, failed24h: 0, idMap: { users: 0, groups: 0, messages: 0 }, storage: { dbMB: 0, mediaCacheMB: 0, mediaCacheLimitMB: 0 }, lagEvents: 0 }),
    needsReview: () => [], endpointRuntime: () => ({ state: 'stopped' }) };
  const panel = await startPanel(options); t.after(() => panel.close());
  const origin = `http://127.0.0.1:${panel.port}`;
  assert.equal((await fetch(origin + '/api/avatars/wxid_fixture_peer')).status, 401);
  const login = await fetch(origin + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_123' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const get = (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { headers: { Cookie: cookie, ...headers } });

  const first = await get('/api/avatars/wxid_fixture_peer');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'image/png');
  assert.match(first.headers.get('cache-control')!, /^private, max-age=\d+$/);
  const etag = first.headers.get('etag')!; assert.match(etag, /^"[\w-]+"$/);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), fixturePng);
  const again = await get('/api/avatars/wxid_fixture_peer', { 'If-None-Match': etag });
  assert.equal(again.status, 304);
  assert.deepEqual(loads, ['wxid_fixture_peer'], 'second request is served from the in-process cache');

  const room = encodeURIComponent(fixtureGroupId);
  const miss = await get(`/api/avatars/wxid_fixture_missing?room=${room}`);
  assert.equal(miss.status, 404);
  // Both are valid 404s; which one depends on whether the background refresh finished in time.
  assert.ok(['avatar_unavailable', 'avatar_refreshing'].includes((await miss.json()).error.code));
  assert.match(miss.headers.get('cache-control')!, /max-age=60/);
  await get(`/api/avatars/wxid_fixture_missing?room=${room}`);
  assert.deepEqual(refreshes, [['wxid_fixture_missing', fixtureGroupId]], 'one upstream refresh with group context');
  // Miss → one refresh → one reload; the miss after the refresh is remembered briefly.
  assert.equal(loads.filter(id => id === 'wxid_fixture_missing').length, 2, 'miss is remembered briefly');
});

async function composed(t: test.TestContext, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c5-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0,
      'messageLog.enabled': true, 'messageLog.includeBody': true, 'messageLog.persist': true,
      'reliability.initialCursor': 'zero', 'upstream.statusIntervalMs': 60000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20', ...extra } });
  let ws: WebSocket | undefined, stream: Awaited<ReturnType<typeof stateStream>> | undefined;
  t.after(async () => { stream?.close(); ws?.terminate(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await runtime.config.createEndpoint({ 'endpoints[].id': 'fixture_ws', 'endpoints[].name': 'Fixture Bot', 'endpoints[].type': 'wsServer',
    'endpoints[].enabled': true, 'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0, 'endpoints[].heartbeatIntervalMs': 0 });
  const received: Record<string, unknown>[] = [];
  ws = new WebSocket(`ws://127.0.0.1:${(runtime.endpointAddress('fixture_ws') as { port: number }).port}/`);
  ws.on('message', data => received.push(JSON.parse(String(data))));
  await once(ws, 'open');
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  stream = await stateStream(base, cookie);
  fake.control.seed({ contacts: [{ id: fixturePeerId }], groups: [{ id: fixtureGroupId }] });
  const list = async () => (await (await fetch(base + '/api/messages', { headers: { Cookie: cookie } })).json()).items as Message[];
  const sendId = async (key: string) => (await (await fetch(`${fake.url}/v1/accounts/${fake.accountId}/sends/by-idempotency-key?key=${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${fake.token}` } })).json()).id as string;
  return { runtime, fake, ws: ws!, received, base, cookie, stream: stream!, list, sendId };
}

test('outbound sent through an endpoint is shown with its source, whichever of event and send result comes first', async t => {
  const c = await composed(t);
  const groupId = c.runtime.store.peer('group', fixtureGroupId).num;

  // 1. Send result first, then the upstream outgoing message.committed.
  c.ws.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: groupId, message: 'Fixture outgoing A', idempotency_key: 'fixture-a' }, echo: 'a' }));
  await until(() => c.fake.requests.some(r => r.path.endsWith('/sends') && r.method === 'POST'), 'upstream send A');
  c.fake.control.driveSend(await c.sendId('fixture_ws:fixture-a#0'), 'accepted', { localMessageId: 'fixture_sent_a' });
  await until(() => c.received.some(r => r.echo === 'a'), 'send A response');
  c.fake.control.commitMessage({ id: 'fixture_sent_a', threadId: fixtureGroupId, senderId: fixtureSelfId, direction: 'outgoing', body: 'Fixture outgoing A' }, 'local_send');
  await until(() => c.stream.messages().some(m => m.id === 'fixture_sent_a'), 'pushed A');
  const pushedA = c.stream.messages().find(m => m.id === 'fixture_sent_a')!;
  assert.equal(pushedA.direction, 'outgoing');
  assert.deepEqual(pushedA.source, { kind: 'endpoint', endpoint: 'fixture_ws', name: 'Fixture Bot' });
  assert.deepEqual((await c.list()).find(m => m.id === 'fixture_sent_a')!.source, pushedA.source);

  // 2. Upstream event first (no source yet), then the send settles: the row is re-pushed with its source.
  c.ws.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: groupId, message: 'Fixture outgoing B', idempotency_key: 'fixture-b' }, echo: 'b' }));
  await until(() => c.fake.requests.filter(r => r.path.endsWith('/sends') && r.method === 'POST').length === 2, 'upstream send B');
  c.fake.control.commitMessage({ id: 'fixture_sent_b', threadId: fixtureGroupId, senderId: fixtureSelfId, direction: 'outgoing', body: 'Fixture outgoing B' }, 'local_send');
  await until(() => c.stream.messages().some(m => m.id === 'fixture_sent_b'), 'pushed B before result');
  assert.equal(c.stream.messages().find(m => m.id === 'fixture_sent_b')!.source, undefined);
  c.fake.control.driveSend(await c.sendId('fixture_ws:fixture-b#0'), 'accepted', { localMessageId: 'fixture_sent_b' });
  await until(() => c.stream.messages().some(m => m.id === 'fixture_sent_b' && m.source?.kind === 'endpoint'), 'B re-pushed with source');
  assert.equal(c.stream.messages().filter(m => m.id === 'fixture_sent_b').at(-1)!.source!.name, 'Fixture Bot');

  // 3. A message sent from the phone stays unlabeled; a renamed endpoint shows its current name.
  c.fake.control.commitMessage({ id: 'fixture_phone', threadId: fixtureGroupId, senderId: fixtureSelfId, direction: 'outgoing', body: 'Fixture from phone' }, 'live');
  await until(() => c.stream.messages().some(m => m.id === 'fixture_phone'), 'pushed phone message');
  assert.equal(c.stream.messages().find(m => m.id === 'fixture_phone')!.source, undefined);
  await c.runtime.config.patchEndpoint('fixture_ws', c.runtime.config.revision, { 'endpoints[].name': 'Fixture Bot 2' });
  assert.equal((await c.list()).find(m => m.id === 'fixture_sent_a')!.source!.name, 'Fixture Bot 2');
});

test('panel debug sends are labeled 面板调试; delivery outcomes are pushed', async t => {
  const c = await composed(t);
  const userId = c.runtime.store.peer('user', fixturePeerId).num;
  const csrf = (await (await fetch(c.base + '/api/session', { headers: { Cookie: c.cookie } })).json()).csrfToken as string;
  const invoke = fetch(c.base + '/api/debug/invoke', { method: 'POST', headers: { Cookie: c.cookie, Origin: c.base, 'Content-Type': 'application/json', 'x-csrf-token': csrf },
    body: JSON.stringify({ action: 'send_private_msg', params: { user_id: userId, message: 'Fixture panel send', idempotency_key: 'debug-fixture' } }) });
  await until(() => c.fake.requests.some(r => r.path.endsWith('/sends') && r.method === 'POST'), 'panel upstream send');
  c.fake.control.driveSend(await c.sendId('panel:debug-fixture#0'), 'accepted', { localMessageId: 'fixture_panel_sent' });
  assert.equal((await invoke).status, 200);
  c.fake.control.commitMessage({ id: 'fixture_panel_sent', threadId: fixturePeerId, senderId: fixtureSelfId, direction: 'outgoing', body: 'Fixture panel send' }, 'local_send');
  await until(() => c.stream.messages().some(m => m.id === 'fixture_panel_sent'), 'pushed panel send');
  assert.deepEqual(c.stream.messages().find(m => m.id === 'fixture_panel_sent')!.source, { kind: 'panel', name: '面板调试' });

  // Inbound message: pushed once committed (pending), again when the WS endpoint delivered it.
  c.fake.control.commitMessage({ id: 'fixture_inbound', threadId: fixtureGroupId, senderId: fixturePeerId, body: 'Fixture inbound' });
  await until(() => c.stream.messages().some(m => m.id === 'fixture_inbound' && m.deliveries.some(d => d.endpoint === 'fixture_ws' && d.state === 'delivered')), 'delivered pushed');
  const states = c.stream.messages().filter(m => m.id === 'fixture_inbound').map(m => m.deliveries[0]?.state);
  assert.equal(states[0], 'pending');
  assert.equal(states.at(-1), 'delivered');
});

test('managed start waits for the bundled daemon before identity refresh and intake', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c5-managed-'));
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = (reservation.address() as { port: number }).port; await new Promise<void>(r => reservation.close(() => r()));
  const logs: string[] = [];
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_managed_bootstrap', log: line => logs.push(line.text),
    initialOverrides: { 'manager.host': '127.0.0.1', 'manager.port': 0, 'upstream.statusIntervalMs': 1000 },
    startNative: options => startBundledNative({ ...options, port, binary: process.execPath,
      prefixArgs: [resolve('test/support/fake-agent-wechat/managed-cli.ts')] }) });
  t.after(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  await until(() => runtime.intake.streamState.state === 'connected', 'managed native stream');
  assert.equal((await runtime.state()).daemon.kind, 'ready');
  assert.ok(!logs.some(line => line.includes('daemon_unavailable') || line.includes('intake_error')), logs.join('\n'));
});
