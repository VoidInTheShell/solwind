import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import type { RuntimeOptions } from '../src/runtime/solwind.ts';
import { startSolwind, nextManagedBackoffMs } from '../src/runtime/solwind.ts';
import { ConfigStore } from '../src/config/store.ts';
import type { ConfigStoreOptions } from '../src/config/store.ts';
import { NativeClient } from '../src/native/client.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown | Promise<unknown>) {
  for (let i = 0; i < 300; i++) { if (await check()) return; await delay(10); }
  assert.fail('condition did not become true');
}
async function setup(t: TestContext, overrides: ConfigStoreOptions['initialOverrides'] = {}, supervisor?: { inspect: () => { pid: number | null; exited: boolean; stopping: boolean; exitCode?: number }; ready: () => Promise<void> }) {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-f2-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const startNative: RuntimeOptions['startNative'] = supervisor ? async () => ({ env: { WECHAT_URL: fake.url, WECHAT_TOKEN_FILE: tokenFile }, ready: supervisor.ready(), inspect: supervisor.inspect, close: async () => {} }) : undefined;
  const runtime = await startSolwind({ dataDir: dir, startNative, allowEphemeralPorts: true, initialOverrides: {
    'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.tokenFile': tokenFile,
    'upstream.accountId': fake.accountId, 'manager.host': '127.0.0.1', 'manager.port': 0,
    'upstream.statusIntervalMs': 120000, 'reliability.initialCursor': 'zero', ...overrides,
  } });
  t.after(async () => { await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await until(() => runtime.intake.snapshot().stream.state === 'connected');
  const patch = async (values: Parameters<ConfigStore['patchGlobal']>[1]) => {
    await runtime.config.patchGlobal(runtime.config.snapshot().revision, values); return runtime.config.apply();
  };
  const endpoint = (id: string, values: Parameters<ConfigStore['createEndpoint']>[0] = {}) => runtime.config.createEndpoint({
    'endpoints[].id': id, 'endpoints[].name': id, 'endpoints[].type': 'wsServer',
    'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0, 'endpoints[].heartbeatIntervalMs': 0, ...values,
  });
  const connect = async (id: string) => {
    const address = runtime.endpointAddress(id) as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/`);
    const rows: Record<string, unknown>[] = [];
    ws.on('message', bytes => rows.push(JSON.parse(String(bytes)) as Record<string, unknown>));
    await once(ws, 'open'); t.after(() => ws.terminate());
    return { ws, rows };
  };
  return { runtime, fake, dir, patch, endpoint, connect };
}

test('A2: signed-out, reconnecting and disconnection time reflect observed account transitions', async t => {
  const { runtime, fake } = await setup(t);
  const before = Date.now();
  fake.control.patchAccount({ connection: 'disconnected', authenticated: false, ownUsername: '' });
  await until(async () => (await runtime.state()).session?.kind === 'signed_out');
  let state = await runtime.state();
  assert.equal(state.daemon.kind, 'ready');
  assert.equal(state.session?.kind, 'signed_out');
  if (state.session?.kind === 'signed_out') { assert.equal(state.session.reason, 'auth_required'); assert.ok(Date.parse(state.session.at) >= before); }
  fake.control.setConnection('reconnecting', true);
  await until(async () => (await runtime.state()).session?.kind === 'reconnecting');
  fake.control.setConnection('disconnected', true);
  await until(async () => (await runtime.state()).session?.kind === 'disconnected');
  state = await runtime.state(); assert.equal(state.account.state, 'offline');
});


test('A2: daemon stopped and restarting states follow supervisor inspection', async t => {
  let exited = false, launches = 0;
  let completeRestart = () => {};
  const restarted = new Promise<void>(resolve => { completeRestart = resolve; });
  const { runtime } = await setup(t, { 'upstream.mode': 'managed' }, {
    inspect: () => ({ pid: 42, exited, stopping: false, exitCode: exited ? 7 : undefined }),
    ready: () => ++launches === 1 ? Promise.resolve() : restarted,
  });
  exited = true;
  assert.equal((await runtime.state()).daemon.kind, 'stopped');
  assert.equal((await runtime.state()).account.state, 'unknown');
  const restart = runtime.panel.client.runtime.restart();
  await until(() => launches === 2);
  assert.equal((await runtime.state()).daemon.kind, 'restarting');
  exited = false; completeRestart(); await restart;
  assert.equal((await runtime.state()).daemon.kind, 'ready');
});

test('A7: occupied endpoint port is isolated, reported, and never prevents native ACK or other delivery', async t => {
  const { runtime, fake, endpoint, connect } = await setup(t);
  const occupied = createServer(); occupied.listen(0, '127.0.0.1'); await once(occupied, 'listening');
  t.after(() => new Promise<void>(resolve => occupied.close(() => resolve())));
  const result = await endpoint('fixture_bad', { 'endpoints[].port': (occupied.address() as { port: number }).port });
  assert.equal(result.applyErrors[0].code, 'EADDRINUSE'); assert.match(result.applyErrors[0].wording, /fixture_bad/);
  await endpoint('fixture_good'); const { rows } = await connect('fixture_good');
  fake.control.commitMessage({ id: 'fixture_isolation', threadId: fixturePeerId });
  await until(() => rows.some(row => row.post_type === 'message'));
  await until(() => runtime.store.cursor(runtime.intake.consumer).acked === runtime.store.cursor(runtime.intake.consumer).persisted);
  assert.equal((await runtime.state()).daemon.kind, 'ready');
});

test('A10: omitted strategy follows configured login strategy, explicit request wins', async t => {
  const { runtime, fake } = await setup(t, { 'upstream.login.strategy': 'qr' });
  await runtime.panel.client.start();
  assert.equal(fake.requests.findLast(row => row.path.endsWith('/login-attempts'))?.body.strategy, 'qr');
  await runtime.panel.client.start('saved-device');
  assert.equal(fake.requests.findLast(row => row.path.endsWith('/login-attempts'))?.body.strategy, 'saved-device');
});

test('A11: maintenance pauses event fanout and sends while logs use configured level and capacity', async t => {
  const { runtime, fake, endpoint, patch } = await setup(t);
  await endpoint('fixture_maintenance');
  await patch({ 'gateway.autoStart': false, 'manager.logLevel': 'warn', 'manager.logMaxEntries': 100 });
  fake.control.commitMessage({ id: 'fixture_maintenance', threadId: fixturePeerId });
  await until(() => runtime.store.cursor(runtime.intake.consumer).acked === fake.control.snapshot().events.at(-1)?.cursor);
  assert.equal(runtime.store.outboxUsage('fixture_maintenance').pending, 0);
  const result = await runtime.dispatcher.invoke({ action: 'send_private_msg', params: {} }, { kind: 'endpoint', endpointId: 'fixture_maintenance' });
  assert.equal(result.retcode, 1503);
  runtime.streams.logs.length = 0;
  runtime.streams.log({ at: '', source: 'fixture', level: 'info', text: 'fixture' });
  for (let i = 0; i < 105; i++) runtime.streams.log({ at: '', source: 'fixture', level: 'warn', text: String(i) });
  assert.equal(runtime.streams.logs.length, 100); assert.equal(runtime.streams.logs[0].text, '5');
  await patch({ 'gateway.autoStart': true });
  fake.control.commitMessage({ id: 'fixture_resumed', threadId: fixturePeerId });
  await until(() => runtime.store.outboxUsage('fixture_maintenance').pending === 1);
});

test('A13: status poll is rescheduled on hot apply', async t => {
  const { runtime, fake, patch } = await setup(t);
  await patch({ 'upstream.statusIntervalMs': 1000, 'upstream.requestTimeoutMs': 500 });
  const count = fake.requests.filter(row => row.path === '/v1/status').length;
  await until(() => fake.requests.filter(row => row.path === '/v1/status').length > count);
  assert.equal((await runtime.state()).daemon.kind, 'ready');
  await patch({ 'upstream.requestTimeoutMs': 10 });
  fake.control.fault({ method: 'GET', path: '/v1/status', latencyMs: 200 });
  await assert.rejects(runtime.native.status(), error => error instanceof Error && 'code' in error && error.code === 'timeout');
});

test('A13: NativeClient timeout changes apply to subsequent requests', async t => {
  const server = createServer((_req, res) => { setTimeout(() => res.end('{}'), 100); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = new NativeClient({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: 'fixture', accountId: 'fixture', timeoutMs: 1000 });
  await client.resource('fixture'); client.setTimeoutMs(10);
  await assert.rejects(client.resource('fixture'), error => error instanceof Error && 'code' in error && error.code === 'timeout');
});

test('A14/A15: deployment directory owns derived native/database paths and bootstrap path', t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-f2-paths-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = new ConfigStore({ dataDir: dir, displayDataDir: dir, initialOverrides: { 'storage.dataDir': 'fixture_ignored' } });
  assert.equal(config.getGlobal('storage.dataDir'), dir);
  assert.equal(config.getGlobal('upstream.managed.dataDir'), join(dir, 'native'));
  assert.equal(config.getGlobal('storage.databasePath'), join(dir, 'solwind.sqlite'));
  assert.equal(config.getGlobal('manager.bootstrapTokenFile'), join(dir, 'panel', 'manager', 'bootstrap-token'));
});

test('B1: connect/disable/enable lifecycle and heartbeat account online truth', async t => {
  const { fake, endpoint, connect } = await setup(t);
  await endpoint('fixture_lifecycle', { 'endpoints[].heartbeatIntervalMs': 1000 });
  const { rows } = await connect('fixture_lifecycle');
  await until(() => rows.some(row => row.sub_type === 'connect'));
  fake.control.setConnection('reconnecting', true);
  await until(() => rows.some(row => row.sub_type === 'disable'));
  await until(() => rows.some(row => row.meta_event_type === 'heartbeat' && (row.status as { online: boolean }).online === false));
  fake.control.setConnection('online', true);
  await until(() => rows.some(row => row.sub_type === 'enable'));
});

test('B3: API-only WS and HTTP without event channels never acquire an outbox', async t => {
  const { runtime, fake, endpoint } = await setup(t);
  await endpoint('fixture_api', { 'endpoints[].role': 'Api' });
  await endpoint('fixture_http', { 'endpoints[].type': 'httpServer', 'endpoints[].enableWebSocket': false });
  fake.control.commitMessage({ id: 'fixture_api_only', threadId: fixturePeerId });
  await until(() => runtime.store.cursor(runtime.intake.consumer).acked === fake.control.snapshot().events.at(-1)?.cursor);
  for (const id of ['fixture_api', 'fixture_http']) assert.equal(runtime.store.outboxUsage(id).pending, 0);
});

test('B1: HTTP POST lifecycle and heartbeat follow account state', async t => {
  const { fake, endpoint } = await setup(t);
  const rows: Record<string, unknown>[] = [];
  const backend = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    rows.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>); res.end('{}');
  });
  backend.listen(0, '127.0.0.1'); await once(backend, 'listening');
  t.after(() => { backend.closeAllConnections(); backend.close(); });
  await endpoint('fixture_post_meta', { 'endpoints[].type': 'httpPost', 'endpoints[].heartbeatIntervalMs': 1000,
    'endpoints[].url': `http://127.0.0.1:${(backend.address() as { port: number }).port}/` });
  fake.control.setConnection('disconnected', false);
  await until(() => rows.some(row => row.sub_type === 'disable'));
  await until(() => rows.some(row => row.meta_event_type === 'heartbeat' && (row.status as { online: boolean }).online === false));
  fake.control.setConnection('online', true);
  await until(() => rows.some(row => row.sub_type === 'enable'));
});

test('B9: startup purge removes old endpoint logs and terminal deliveries while retaining pending delivery', async t => {
  const { runtime, dir, endpoint } = await setup(t);
  await endpoint('fixture_retention');
  const db = new DatabaseSync(join(dir, 'solwind.sqlite')); t.after(() => db.close());
  db.prepare("INSERT INTO endpoint_log(endpoint_id,at,kind,name,summary,result) VALUES(?,?,'event','fixture','','ok')").run('fixture_retention', '2000-01-01T00:00:00.000Z');
  for (const state of ['accepted', 'pending']) db.prepare('INSERT INTO deliveries(endpoint_id,account_id,message_native,cursor,state,updated_at) VALUES(?,?,?,?,?,?)').run('fixture_retention', 'fixture', 'fixture_' + state, '1', state, '2000-01-01T00:00:00.000Z');
  await until(() => db.prepare('SELECT count(*) AS n FROM endpoint_log').get()?.n === 0);
  assert.deepEqual(db.prepare('SELECT state FROM deliveries').all().map(row => row.state), ['pending']);
});

test('B10: wildcard listener media URL is a concrete destination and respects configured public URL', async t => {
  const { runtime, patch } = await setup(t, { 'manager.host': '0.0.0.0' });
  const base = new URL(runtime.config.getGlobal('media.proxy.publicBaseUrl'));
  assert.notEqual(base.hostname, '0.0.0.0'); assert.equal(Number(base.port), runtime.panel.port);
  await patch({ 'media.proxy.publicBaseUrl': 'https://fixture.example/media/' });
  assert.equal(runtime.config.getGlobal('media.proxy.publicBaseUrl'), 'https://fixture.example/media/');
});

test('C: composed get_version_info and about use package release version', async t => {
  const { runtime } = await setup(t);
  const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  const result = await runtime.dispatcher.invoke({ action: 'get_version_info', params: {} }, { kind: 'panel' });
  assert.equal((result.data as { app_version: string }).app_version, version);
  // about is authenticated, use the same bootstrap flow as a fresh panel client.
  const token = readFileSync(runtime.config.getGlobal('manager.bootstrapTokenFile'), 'utf8').trim();
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ bootstrapToken: token, password: 'fixture_password_12345' }) });
  const about = await fetch(base + '/api/about', { headers: { Cookie: login.headers.get('set-cookie')!.split(';')[0] } });
  assert.equal(((await about.json()) as { version: string }).version, version);
});

test('B9: managed crash-restart backoff doubles up to 30s and resets after 60s uptime', async t => {
  assert.equal(nextManagedBackoffMs(0, 0), 1000);
  assert.equal(nextManagedBackoffMs(1000, 5000), 2000);
  assert.equal(nextManagedBackoffMs(2000, 5000), 4000);
  assert.equal(nextManagedBackoffMs(16000, 5000), 30000);
  assert.equal(nextManagedBackoffMs(30000, 5000), 30000);
  assert.equal(nextManagedBackoffMs(30000, 60000), 1000);

  const dir = mkdtempSync(join(tmpdir(), 'solwind-b9-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'token');
  writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  let exited = false, launches = 0;
  const logs: string[] = [];
  const runtime = await startSolwind({
    dataDir: dir,
    allowEphemeralPorts: true,
    managedBackoff: { minMs: 25, maxMs: 75, stableResetMs: 1600 },
    log: line => logs.push(line.text),
    startNative: async () => {
      launches++;
      exited = false;
      return {
        env: { WECHAT_URL: fake.url, WECHAT_TOKEN_FILE: tokenFile },
        ready: Promise.resolve(),
        inspect: () => ({ pid: 100 + launches, exited, stopping: false, exitCode: exited ? 1 : undefined }),
        close: async () => {},
      };
    },
    initialOverrides: {
      'upstream.mode': 'managed', 'upstream.accountId': fake.accountId,
      'manager.host': '127.0.0.1', 'manager.port': 0, 'upstream.statusIntervalMs': 1000,
    },
  });
  t.after(async () => { await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await until(() => launches === 1);
  // Make refreshIdentity fail while exited by disconnecting fake status briefly or triggering via pollStatus:
  // wait: fake server is up, so make native.status throw while exited!
  const origStatus = runtime.native.status.bind(runtime.native);
  runtime.native.status = async () => { if (exited) throw new Error('daemon_down'); return origStatus(); };
  // Crash 1 -> 25ms backoff
  exited = true;
  await until(() => launches === 2, 3000);
  assert.ok(logs.includes('daemon_restart_backoff 25ms'));
  // Crash 2 quickly -> 50ms backoff
  exited = true;
  await until(() => launches === 3, 3000);
  assert.ok(logs.includes('daemon_restart_backoff 50ms'));
  // Stay up longer than stableResetMs (1600ms), then crash -> resets to 25ms
  await new Promise(r => setTimeout(r, 1700));
  exited = true;
  await until(() => launches === 4, 3000);
  assert.equal(logs.filter(l => l === 'daemon_restart_backoff 25ms').length, 2);
});
