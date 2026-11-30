import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startBundledNative } from '../src/runtime/bundled-native.ts';
import { ConfigStore } from '../src/config/store.ts';
import { startSolwind } from '../src/runtime/solwind.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureGroupId, fixturePeerId, fixturePng } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown, name: string) {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out: ' + name);
}

test('real composition: bootstrap, isolated fanout, WS send, media, state and durable restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-e2e-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const posts: Record<string, unknown>[] = [];
  const backend = createServer(async (req, res) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); posts.push(JSON.parse(Buffer.concat(chunks).toString())); res.end('{}'); });
  backend.listen(0, '127.0.0.1'); await once(backend, 'listening');
  const postPort = (backend.address() as { port: number }).port;
  const logs: string[] = [];
  const options = { dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token',
    log: (line: { text: string }) => logs.push(line.text),
    initialOverrides: { 'upstream.mode': 'headless' as const, 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0,
      'messageLog.enabled':true, 'messageLog.includeBody':true, 'messageLog.persist':true,
      'reliability.initialCursor': 'zero' as const, 'upstream.statusIntervalMs': 1000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20' } };
  let runtime = await startSolwind(options);
  let ws: WebSocket | undefined;
  t.after(async () => { ws?.terminate(); await runtime.close(); backend.closeAllConnections(); await new Promise<void>(r => backend.close(() => r())); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const common = { 'endpoints[].enabled': true, 'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0,
    'endpoints[].heartbeatIntervalMs': 0, 'endpoints[].reconnectIntervalMs': 1000 };
  await runtime.config.createEndpoint({ ...common, 'endpoints[].id': 'fixture_ws', 'endpoints[].name': 'Fixture WS', 'endpoints[].type': 'wsServer' });
  await runtime.config.createEndpoint({ ...common, 'endpoints[].id': 'fixture_post', 'endpoints[].name': 'Fixture POST', 'endpoints[].type': 'httpPost', 'endpoints[].url': `http://127.0.0.1:${postPort}/` });
  const received: Record<string, unknown>[] = [];
  async function connect() {
    const address = runtime.endpointAddress('fixture_ws') as { port: number };
    ws = new WebSocket(`ws://127.0.0.1:${address.port}/`);
    ws.on('message', data => received.push(JSON.parse(String(data))));
    await once(ws, 'open');
  }
  await connect();
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const response = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ bootstrapToken: options.bootstrapToken, password: 'fixture_password_12345' }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const streamAbort = new AbortController();
  const stream = await fetch(base + '/api/state/stream', { headers: { Cookie: cookie }, signal: streamAbort.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  const initial = new TextDecoder().decode((await reader.read()).value); assert.match(initial, /event: ready/); assert.match(initial, /"pipeline":"running"/);
  streamAbort.abort(); await reader.cancel().catch(() => {});
  fake.control.seed({ contacts: [{ id: fixturePeerId }], groups: [{ id: fixtureGroupId }] });
  fake.control.commitMessage({ id: 'fixture_inbound_1', threadId: fixtureGroupId, body: 'Fixture inbound text' }, 'catchup');
  await until(() => received.some(row => (row.wechat as { message_id?: string })?.message_id === 'fixture_inbound_1') && posts.length === 1, 'fanout');
  assert.equal(received.filter(row => (row.wechat as { message_id?: string })?.message_id === 'fixture_inbound_1').length, 1);
  const messages = await (await fetch(base+'/api/messages?thread='+encodeURIComponent(fixtureGroupId),{headers:{Cookie:cookie}})).json();
  assert.equal(messages.total,1); assert.equal(messages.items[0].id,'fixture_inbound_1');
  assert.deepEqual(messages.items[0].deliveries.map((d: {endpoint:string}) => d.endpoint),['fixture_post','fixture_ws']);
  const messageDetail = await (await fetch(base+'/api/messages/fixture_inbound_1',{headers:{Cookie:cookie}})).json();
  assert.equal(messageDetail.onebot.wechat.message_id,'fixture_inbound_1');
  const groupId = runtime.store.peer('group', fixtureGroupId).num;
  ws!.send(JSON.stringify({ action: 'send_group_msg', params: { group_id: groupId, message: 'Fixture outgoing text', idempotency_key: 'fixture-key' }, echo: 'fixture-send' }));
  await until(() => fake.requests.some(req => req.path.endsWith('/sends') && req.method === 'POST'), 'upstream send');
  const send = fake.requests.find(req => req.path.endsWith('/sends') && req.method === 'POST')!;
  assert.equal(send.headers['idempotency-key'], 'fixture_ws:fixture-key#0');
  assert.equal(send.body.threadId, fixtureGroupId);
  const lookup = await (await fetch(`${fake.url}/v1/accounts/${fake.accountId}/sends/by-idempotency-key?key=fixture_ws:fixture-key%230`, { headers: { Authorization: `Bearer ${fake.token}` } })).json();
  fake.control.driveSend(lookup.id, 'accepted', { localMessageId: 'fixture_sent' });
  await until(() => received.some(row => row.echo === 'fixture-send'), 'send response');
  const overview = await (await fetch(base + '/api/overview', { headers: { Cookie: cookie } })).json();
  assert.equal(overview.client.account.pipeline, 'running'); assert.equal(overview.endpoints.length, 2);
  fake.control.commitMessage({ id: 'fixture_image', threadId: fixtureGroupId, type: 3, body: '' });
  fake.control.seedMedia({ id: 'fixture_asset', messageId: 'fixture_image', kind: 'image', state: 'available', bytes: fixturePng.toString('base64'), encoding: 'base64', contentType: 'image/png' });
  await until(() => received.some(row => (row.wechat as { message_id?: string })?.message_id === 'fixture_image'), 'image push');
  const image = received.find(row => (row.wechat as { message_id?: string })?.message_id === 'fixture_image')!;
  const imageUrl = ((image.message as { type: string; data: { url: string } }[]).find(segment => segment.type === 'image'))!.data.url;
  const media = await fetch(imageUrl); assert.equal(media.status, 200); assert.deepEqual(Buffer.from(await media.arrayBuffer()), fixturePng);
  await until(() => runtime.store.outboxUsage('fixture_post').pending === 0, 'post drain');
  backend.closeAllConnections(); await new Promise<void>(r => backend.close(() => r()));
  fake.control.commitMessage({ id: 'fixture_isolated', threadId: fixtureGroupId });
  await until(() => received.some(row => (row.wechat as { message_id?: string })?.message_id === 'fixture_isolated'), 'WS keeps receiving');
  assert.equal(runtime.store.outboxUsage('fixture_post').pending, 1);
  const cursor = runtime.store.cursor(runtime.intake.consumer).persisted;
  await until(() => runtime.store.cursor(runtime.intake.consumer).acked === cursor, 'ACK continues');
  const consumer = runtime.intake.consumer;
  ws!.terminate(); await runtime.close();
  runtime = await startSolwind(options); await connect();
  assert.equal(runtime.intake.consumer, consumer);
  // Explicit replay exercises re-ACK of the already durable commit with no new outbox rows.
  const before = received.filter(row => row.post_type === 'message').length;
  await runtime.intake.accept({ cursor, kind: 'message.committed', data: { messageId: 'fixture_isolated' }, createdAt: new Date().toISOString() });
  await delay(100);
  assert.equal(received.filter(row => row.post_type === 'message').length, before);
  assert.equal(runtime.store.outboxUsage('fixture_post').pending, 1);
  const oldLink = await fetch(`http://127.0.0.1:${runtime.panel.port}${new URL(imageUrl).pathname}`); assert.equal(oldLink.status, 200); // old listener port may differ; token tested below
  assert.ok(logs.includes('solwind_started'));
  assert.ok(!logs.some(line => line.includes('Fixture inbound text') || line.includes(fake.token)));
});


test('process crash window: restart re-ACKs persisted cursor without another HTTP delivery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-reack-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  let count = 0;
  const post = createServer(async (req, res) => { for await (const _chunk of req) { /* drain */ } count++; res.end('{}'); });
  post.listen(0, '127.0.0.1'); await once(post, 'listening');
  const panelReservation = createServer(); panelReservation.listen(0, '127.0.0.1'); await once(panelReservation, 'listening');
  const panelPort = (panelReservation.address() as { port: number }).port; await new Promise<void>(r => panelReservation.close(() => r()));
  const config = new ConfigStore({ dataDir: dir, displayDataDir: dir });
  await config.patchGlobal(config.revision, { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId, 'upstream.tokenFile': tokenFile,
    'reliability.initialCursor': 'zero', 'upstream.consumerName': 'fixture-process', 'upstream.sse.reconnectBackoffMs': '30000', 'manager.host': '127.0.0.1', 'manager.port': panelPort });
  await config.createEndpoint({ 'endpoints[].id': 'fixture_post', 'endpoints[].name': 'Fixture POST', 'endpoints[].type': 'httpPost',
    'endpoints[].url': `http://127.0.0.1:${(post.address() as { port: number }).port}/` });
  let child: ReturnType<typeof spawn> | undefined;
  let database: DatabaseSync | undefined;
  const start = async () => {
    child = spawn(process.execPath, ['src/index.ts'], { env: { ...process.env, SOLWIND_DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout!.on('data', bytes => { output += bytes; }); child.stderr!.on('data', bytes => { output += bytes; });
    await until(() => { assert.equal(child!.exitCode, null, output); return output.includes('solwind_started'); }, 'process startup');
  };
  const stop = async () => { if (!child || child.exitCode !== null) return; const exit = once(child, 'exit'); child.kill('SIGTERM'); const [code] = await exit; assert.equal(code, 0); child = undefined; };
  t.after(async () => { database?.close(); await stop(); await fake.close(); post.closeAllConnections(); await new Promise<void>(r => post.close(() => r())); rmSync(dir, { recursive: true, force: true }); });
  fake.control.fault({ method: 'POST', path: '/consumers/fixture-process/ack', status: 500, times: 1 });
  await start();
  fake.control.commitMessage({ id: 'fixture_crash_window', threadId: fixturePeerId });
  await until(() => count === 1, 'first delivery');
  await until(() => fake.requests.some(req => req.path.endsWith('/ack')), 'failed ACK attempt');
  await stop();
  database = new DatabaseSync(join(dir, 'solwind.sqlite'), { readOnly: true });
  const saved = database.prepare('SELECT persisted,acked FROM cursor').get()!;
  assert.notEqual(saved.persisted, saved.acked);
  database.close(); database = undefined;
  const ackRequestsBefore = fake.requests.filter(req => req.path.endsWith('/ack')).length;
  await start();
  await until(() => fake.requests.filter(req => req.path.endsWith('/ack')).length > ackRequestsBefore, 'restart re-ACK');
  await delay(100);
  assert.equal(count, 1);
  const ack = fake.requests.filter(req => req.path.endsWith('/ack')).at(-1)!;
  assert.equal(ack.body.cursor, '1');
});


test('unavailable daemon leaves the panel usable and restart-only configuration unapplied', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-unavailable-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const url = fake.url; await fake.close();
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, initialOverrides: {
    'upstream.mode': 'headless', 'upstream.url': url, 'upstream.accountId': fake.accountId, 'upstream.tokenFile': tokenFile,
    'manager.host': '127.0.0.1', 'manager.port': 0, 'upstream.sse.reconnectBackoffMs': '10,20',
  } });
  t.after(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  const state = await runtime.state(); assert.equal(state.account!.state, 'unknown'); assert.equal(state.account!.pipeline, 'paused');
  assert.equal('pid' in state.account!.daemon, false);
  const session = await fetch(`http://127.0.0.1:${runtime.panel.port}/api/session`); assert.equal(session.status, 200);
  await runtime.config.patchGlobal(runtime.config.revision, { 'manager.port': 5189 });
  const applied = await runtime.config.apply(); assert.ok(applied.restartRequired.length > 0);
  assert.notEqual(runtime.panel.port, 5189);
});


test('managed first run creates its configured account through the shared NativePort before QR login', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-managed-'));
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = (reservation.address() as { port: number }).port; await new Promise<void>(r => reservation.close(() => r()));
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_managed_bootstrap',
    initialOverrides: { 'manager.host': '127.0.0.1', 'manager.port': 0 },
    startNative: options => startBundledNative({ ...options, port, binary: process.execPath,
      prefixArgs: [resolve('test/support/fake-agent-wechat/managed-cli.ts')] }) });
  t.after(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  await until(() => runtime.intake.streamState.state === 'connected', 'managed native stream');
  const state = await runtime.state(); assert.equal(state.daemon.kind, 'ready');
  assert.equal(state.account!.state, 'signed_out'); assert.ok(state.account!.daemon.pid);
  const login = await runtime.panel.client.start('qr'); assert.equal(login.step, 'awaiting_scan');
  const qr = await runtime.panel.client.qr(login.id, login.generation);
  assert.deepEqual(Buffer.from(qr.bytes), fixturePng);
});
