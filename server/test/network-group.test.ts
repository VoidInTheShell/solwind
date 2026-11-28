import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { startNetworkGroup } from '../src/transport/group.ts';
import { Store } from '../src/store/sqlite.ts';

const TOKEN = 'network-group-fixture-token';
const entry = (id, patch = {}) => ({ id, name: id, accessToken: TOKEN, port: 0, ...patch });
const event = { time: 1, self_id: 123, post_type: 'message', message_type: 'private',
  message_id: 5, raw_message: 'a&#91;&amp;b', message: [{ type: 'text', data: { text: 'a[&b' } }] };
const ok = request => ({ status: 'ok', retcode: 0, data: request.params ?? {}, echo: request.echo });
function observe(ws) {
  const messages = [], waiting = [];
  ws.on('error', () => {});
  ws.on('message', data => {
    const value = JSON.parse(data.toString());
    const waiter = waiting.find(w => w.match(value));
    if (waiter) { waiting.splice(waiting.indexOf(waiter), 1); clearTimeout(waiter.timer); waiter.resolve(value); }
    else messages.push(value);
  });
  return match => {
    const i = messages.findIndex(match);
    if (i !== -1) return Promise.resolve(messages.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve, timer: setTimeout(() => reject(new Error('No expected network message')), 2500) };
      waiting.push(waiter);
    });
  };
}
async function group(t, networks, options = {}) {
  const calls = [];
  const runtime = await startNetworkGroup({ config: { networks, heartbeatMs: 60000 }, selfId: 123,
    status: () => ({ online: true, good: true }), dispatch: async r => { calls.push(r); return ok(r); }, ...options });
  t.after(() => runtime.close());
  return { runtime, calls, port: id => runtime.inspect().networks.find(n => n.id === id).address.port,
    async connect(id, path = '/', opts = {}) {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port(id)}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` }, ...opts });
      const next = observe(ws); t.after(() => ws.terminate()); await once(ws, 'open'); return { ws, next };
    } };
}
function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, agent: false,
      headers: { Authorization: `Bearer ${TOKEN}`, ...headers } }, res => {
      const chunks = []; res.on('data', b => chunks.push(b)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    }); req.on('error', reject); req.end(body);
  });
}
function rejected(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` }, ...options });
    ws.on('error', () => {}); ws.on('unexpected-response', (_r, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); });
    ws.on('open', () => { ws.terminate(); reject(new Error('unexpected upgrade')); });
  });
}
async function server(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return server;
}
async function storeFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'network-store-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.sqlite'); let store = new Store({ path });
  t.after(() => store.close());
  return { get store() { return store; }, reopen() { store.close(); store = new Store({ path }); return store; } };
}

test('network topology has explicit paths/roles and per-network formatting without durable mutation', async t => {
  const f = await group(t, { httpServers: [entry('http', { path: '/bot', enableWebSocket: true })],
    wsServers: [entry('string', { path: '/socket', role: 'Event', messageFormat: 'string' })] });
  const before = structuredClone(event);
  const a = await f.connect('http', '/bot/event');
  const b = await f.connect('string', '/socket');
  const api = await f.connect('http', '/bot/api');
  api.ws.send(JSON.stringify({ action: 'test', params: { n: 1 }, echo: 'matched' }));
  assert.equal((await api.next(x => x.echo === 'matched')).retcode, 0);
  assert.equal(await f.runtime.publish(event), true);
  assert.deepEqual((await a.next(x => x.post_type === 'message')).message, event.message);
  assert.equal((await b.next(x => x.post_type === 'message')).message, event.raw_message);
  assert.deepEqual(event, before);
  assert.equal((await request(f.port('http'), '/bot/test')).status, 200);
  assert.equal((await request(f.port('http'), '/test')).status, 404);
  assert.equal((await request(f.port('string'), '/test')).status, 404);
  assert.equal(await rejected(f.port('http'), '/event'), 404);
  assert.equal(await rejected(f.port('string'), '/socket/api'), 404);
  assert.equal(f.runtime.inspect().networks.length, 2);
  assert.ok(!JSON.stringify(f.runtime.inspect()).includes(TOKEN));
});

test('network auth/origin/Host and per-listener payload bounds fail before dispatch', async t => {
  const f = await group(t, { httpServers: [entry('h', { enableWebSocket: true, maxPayloadBytes: 1024 })] });
  assert.equal((await request(f.port('h'), '/x', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await request(f.port('h'), '/x', { headers: { Host: 'attacker.invalid', Origin: 'http://attacker.invalid' } })).status, 403);
  assert.equal((await request(f.port('h'), '/x', { headers: { Origin: 'null' } })).status, 403);
  for (const path of ['/a/../x', '/%2e%2e/x', '/%2fx', '//x', '/a\\x']) {
    assert.equal((await request(f.port('h'), path)).status, 400, path);
  }
  assert.equal((await request(f.port('h'), '/', { method: 'POST', body: 'x'.repeat(1025) })).status, 413);
  assert.equal(await rejected(f.port('h'), '/', { headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'http://other.invalid' } }), 403);
  const c = await f.connect('h');
  const closing = once(c.ws, 'close'); c.ws.send('x'.repeat(1025));
  assert.equal((await closing)[0], 1009);
  assert.equal(f.calls.length, 0);
});

test('disabled and action-only topology never claims event delivery; empty topology opens no listener', async t => {
  const empty = await group(t, {});
  assert.equal(empty.runtime.address(), null); assert.equal(await empty.runtime.publish(event), false);
  const f = await group(t, { httpServers: [entry('disabled', { enabled: false, accessToken: '' }), entry('actions')],
    wsServers: [entry('api', { role: 'Api' })] });
  await f.connect('api');
  assert.equal(await f.runtime.publish(event), false);
  assert.equal(f.runtime.inspect().networks[0].state, 'disabled');
  assert.equal(await rejected(f.port('actions'), '/'), 404);
});

test('POST is exact signed formatted JSON, bounded and never executes response quickops', async t => {
  const received = [];
  const sink = await server(t, (req, res) => {
    const chunks = []; req.on('data', b => chunks.push(b)); req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.setHeader('Content-Type', 'application/json'); res.end('{"reply":"must not execute"}');
    });
  });
  const f = await group(t, { httpClients: [{ id: 'post', name: 'reporter', url: `http://127.0.0.1:${sink.address().port}/events`,
    accessToken: TOKEN, messageFormat: 'string', timeoutMs: 1000 }] });
  assert.equal(await f.runtime.publish(event), true);
  assert.equal(await f.runtime.publish(event), true);
  assert.equal(received.length, 1);
  assert.equal(received[0].headers['x-self-id'], '123');
  assert.equal(received[0].headers['x-signature'], `sha1=${createHmac('sha1', TOKEN).update(received[0].body).digest('hex')}`);
  assert.equal(JSON.parse(received[0].body).message, event.raw_message);
  assert.equal(f.calls.length, 0);
});

test('POST never follows redirects; oversized response, partial response and timeout fail without retry', async t => {
  let redirected = 0, attempts = 0;
  const target = await server(t, (_req, res) => { redirected++; res.end(); });
  const sink = await server(t, (req, res) => {
    attempts++; req.resume();
    if (req.url === '/redirect') { res.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/` }); res.end(); }
    else if (req.url === '/large') res.end('x'.repeat(65537));
    else if (req.url === '/partial') { res.writeHead(200, { 'Content-Length': 100 }); res.write('x'); res.destroy(); }
    // /timeout deliberately produces no response.
  });
  for (const path of ['redirect', 'large', 'partial', 'timeout']) {
    const f = await group(t, { httpClients: [{ id: path, url: `http://127.0.0.1:${sink.address().port}/${path}`, timeoutMs: 100 }] });
    assert.equal(await f.runtime.publish(event), false);
    assert.equal(await f.runtime.publish(event), false);
  }
  assert.equal(attempts, 4); assert.equal(redirected, 0);
});

test('durable POST claims survive restart, failed/unknown never replay, accepted remains accepted', async t => {
  const db = await storeFixture(t); let attempts = 0;
  const sink = await server(t, (req, res) => { attempts++; req.resume(); if (req.url === '/ok') res.end(); else { res.writeHead(500); res.end(); } });
  const networks = { httpClients: [{ id: 'durable', url: `http://127.0.0.1:${sink.address().port}/bad`, timeoutMs: 100 }] };
  db.store.acceptEvent('1', event); const eventId = db.store.pending()[0].id;
  let f = await group(t, networks, { store: db.store });
  assert.equal(await f.runtime.publish(event, { eventId }), false); await f.runtime.close();
  f = await group(t, networks, { store: db.reopen() });
  assert.equal(await f.runtime.publish(event, { eventId }), false); assert.equal(attempts, 1);
  assert.equal(db.store.pendingCount(), 1); assert.equal(db.store.eventPostStats().failed, 1); await f.runtime.close();
  const second = { ...event, message_id: 6 }; db.store.acceptEvent('2', second);
  const id2 = db.store.pending()[1].id;
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(JSON.stringify(second)).digest('hex');
  assert.deepEqual(db.store.claimEventPost('durable', id2, hash), { claimed: true, state: 'unknown' });
  f = await group(t, networks, { store: db.reopen() });
  assert.equal(await f.runtime.publish(second, { eventId: id2 }), false); assert.equal(attempts, 1); await f.runtime.close();
  assert.throws(() => db.store.claimEventPost('durable', id2, 'a'.repeat(64)), { code: 'event_post_conflict' });
  const accepted = { httpClients: [{ id: 'new-scope', url: `http://127.0.0.1:${sink.address().port}/ok`, timeoutMs: 1000 }] };
  f = await group(t, accepted, { store: db.store });
  assert.equal(await f.runtime.publish(event, { eventId }), true); await f.runtime.close();
  f = await group(t, accepted, { store: db.reopen() });
  assert.equal(await f.runtime.publish(event, { eventId }), true); assert.equal(attempts, 2);
  assert.equal(db.store.eventPostStats().unknown, 1);
});

test('partial startup failure releases earlier listener and leaves no acquired network', async t => {
  const occupied = await server(t, (_req, res) => res.end());
  const reserve = await server(t, (_req, res) => res.end()); const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  await assert.rejects(startNetworkGroup({ config: { networks: { httpServers: [entry('first', { port }),
    entry('second', { port: occupied.address().port })] } }, dispatch: ok, selfId: 123, status: () => ({}) }), { code: 'network_start_failed' });
  const reclaimed = http.createServer(); reclaimed.listen(port, '127.0.0.1'); await once(reclaimed, 'listening');
  await new Promise(resolve => reclaimed.close(resolve));
});

test('reverse WS uses configured role/format and no extra listener', async t => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(wss, 'listening');
  t.after(() => new Promise(resolve => { for (const ws of wss.clients) ws.terminate(); wss.close(resolve); }));
  let headers, next;
  const connected = new Promise(resolve => wss.on('connection', (ws, req) => { headers = req.headers; next = observe(ws); resolve(ws); }));
  const f = await group(t, { wsClients: [{ id: 'reverse', url: `ws://127.0.0.1:${wss.address().port}/`, role: 'Event',
    accessToken: TOKEN, messageFormat: 'string', reconnectIntervalMs: 1000 }] });
  const ws = await connected;
  await next(x => x.meta_event_type === 'lifecycle');
  assert.equal(headers['x-client-role'], 'Event'); assert.equal(headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(f.runtime.address(), null); assert.equal(await f.runtime.publish(event), true);
  assert.equal((await next(x => x.post_type === 'message')).message, event.raw_message);
  ws.send(JSON.stringify({ action: 'test', echo: 'forbidden' }));
  const pong = once(ws, 'pong'); ws.ping(); await pong; assert.equal(f.calls.length, 0);
  assert.equal(f.runtime.inspect().reverseState, 'open');
});

test('all HTTP endpoints share request/action admission bounds and close is idempotent', async t => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const f = await group(t, { httpServers: [entry('a'), entry('b')] }, { dispatch: async request => { await blocked; return ok(request); } });
  t.after(() => release());
  const requests = Array.from({ length: 32 }, (_, i) => request(f.port(i % 2 ? 'a' : 'b'), '/test'));
  const { setTimeout: delay } = await import('node:timers/promises');
  const deadline = Date.now() + 2000;
  while (f.runtime.inspect().activeActions < 32) {
    if (Date.now() > deadline) assert.fail('Expected bounded action admission');
    await delay(5);
  }
  assert.equal((await request(f.port('a'), '/test')).status, 503);
  release(); await Promise.all(requests);
  await f.runtime.close(); await f.runtime.close(); assert.equal(f.runtime.inspect().listening, false);
});

test('durable timeout outcome is unknown and restart never repeats the attempted POST', async t => {
  const db = await storeFixture(t); let attempts = 0;
  const sink = await server(t, (req, _res) => { attempts++; req.resume(); });
  const networks = { httpClients: [{ id: 'timeout', url: `http://127.0.0.1:${sink.address().port}/`, timeoutMs: 100 }] };
  db.store.acceptEvent('1', event); const eventId = db.store.pending()[0].id;
  let f = await group(t, networks, { store: db.store });
  assert.equal(await f.runtime.publish(event, { eventId }), false); assert.equal(db.store.eventPostStats().unknown, 1);
  await f.runtime.close();
  f = await group(t, networks, { store: db.reopen() });
  assert.equal(await f.runtime.publish(event, { eventId }), false); assert.equal(attempts, 1);
});

test('aborted group startup fails without any listener and abort closes a running group', async t => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(startNetworkGroup({ config: { networks: {} }, dispatch: ok, selfId: 123, status: () => ({}), signal: controller.signal }), { code: 'aborted' });
  const live = new AbortController();
  const f = await group(t, { httpServers: [entry('h')] }, { signal: live.signal });
  live.abort(); await f.runtime.close(); assert.equal(f.runtime.inspect().listening, false);
});

test('POST close aborts active IO and settles before Store close; group POST concurrency is bounded', async t => {
  let active = 0, maximum = 0;
  const responses = [];
  const sink = await server(t, (req, res) => {
    active++; maximum = Math.max(maximum, active); responses.push(res); req.resume();
    res.once('close', () => active--);
  });
  const db = await storeFixture(t); db.store.acceptEvent('1', event); const eventId = db.store.pending()[0].id;
  const f = await group(t, { httpClients: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`,
    url: `http://127.0.0.1:${sink.address().port}/`, timeoutMs: 1000 })) }, { store: db.store });
  const pending = f.runtime.publish(event, { eventId });
  const { setTimeout: delay } = await import('node:timers/promises');
  const deadline = Date.now() + 2000;
  while (maximum < 8) { if (Date.now() > deadline) assert.fail('Expected report requests'); await delay(5); }
  assert.equal(maximum, 8);
  await f.runtime.close(); assert.equal(await pending, false);
  assert.equal(db.store.eventPostStats().unknown, 8);
  for (const res of responses) res.destroy();
});

test('POST claim survives actual worker crash before any network effect', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'network-crash-')); const path = join(dir, 'state.sqlite');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { Store } from './src/store/sqlite.ts';
    import { createHash } from 'node:crypto';
    const store = new Store({path:process.argv[1]});
    const event = {post_type:'notice',notice_type:'fixture'};
    store.acceptEvent('1',event);
    store.claimEventPost('crashed',1,createHash('sha256').update(JSON.stringify(event)).digest('hex'));
    process.kill(process.pid,'SIGKILL');
  `, path], { cwd: new URL('../', import.meta.url), stdio: 'ignore' });
  const [code, signal] = await once(child, 'exit'); assert.equal(code, null); assert.equal(signal, 'SIGKILL');
  const store = new Store({ path }); t.after(() => store.close());
  assert.equal(store.eventPostStats().unknown, 1); assert.equal(store.pendingCount(), 1);
  let attempts = 0;
  const sink = await server(t, (req, res) => { attempts++; req.resume(); res.end(); });
  const f = await group(t, { httpClients: [{ id: 'crashed', url: `http://127.0.0.1:${sink.address().port}/` }] }, { store });
  assert.equal(await f.runtime.publish({ post_type: 'notice', notice_type: 'fixture' }, { eventId: 1 }), false);
  assert.equal(attempts, 0);
});

test('POST diagnostics distinguish configured endpoint, accepted, and unknown without phantom sockets', async t => {
  const sink = await server(t, (req, res) => { req.resume(); res.end(); });
  const f = await group(t, { httpClients: [{ id: 'unsigned', url: `http://127.0.0.1:${sink.address().port}/` }] });
  let facts = f.runtime.inspect();
  assert.equal(facts.eventConnections, 0); assert.equal(facts.configuredPostEndpoints, 1);
  assert.equal(facts.networks[0].state, 'configured'); assert.equal(facts.networks[0].lastOutcome, 'never');
  assert.equal(facts.networks[0].signatureConfigured, false);
  assert.equal(await f.runtime.publish(event), true);
  facts = f.runtime.inspect(); assert.equal(facts.networks[0].lastOutcome, 'accepted');
  assert.ok(facts.networks[0].lastAttemptAt); assert.equal(facts.networks[0].eventConnections, 0);
});
