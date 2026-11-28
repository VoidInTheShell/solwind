import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { startTransports } from '../src/transport/endpoints.ts';

const TOKEN = 'transport-test-token';
const ok = request => ({ status: 'ok', retcode: 0, data: request.params ?? {},
  ...(Object.hasOwn(request, 'echo') ? { echo: request.echo } : {}) });

// Queue listeners are installed before open, so the immediate lifecycle event
// cannot race a test attaching its message listener after the handshake.
function queue() {
  const items = [];
  const waiters = new Set();
  return {
    items,
    push(value) {
      for (const waiter of waiters) {
        if (!waiter.predicate(value)) continue;
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(value);
        return;
      }
      items.push(value);
    },
    next(predicate = () => true, timeout = 2500) {
      const index = items.findIndex(predicate);
      if (index !== -1) return Promise.resolve(items.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error('Timed out waiting for transport event'));
        }, timeout);
        waiters.add(waiter);
      });
    },
  };
}

function observe(ws) {
  const inbox = queue();
  ws.on('error', () => {});
  ws.on('message', (data, binary) => {
    assert.equal(binary, false);
    inbox.push(JSON.parse(data.toString()));
  });
  return { ws, inbox };
}

async function fixture(t, options = {}) {
  const calls = [];
  const logs = [];
  let health = { online: true, good: true, private: 'must-not-leak' };
  const gateway = await startTransports({
    config: { host: '127.0.0.1', port: 0, accessToken: TOKEN,
      reverseUrl: null, reverseToken: '', heartbeatMs: 60000,
      reconnectMs: 25, maxConnections: 32, ...options.config },
    selfId: 12345,
    status: options.status ?? (() => health),
    log: (...args) => logs.push(args),
    dispatch: async request => {
      calls.push(request);
      return options.dispatch ? options.dispatch(request) : ok(request);
    },
  });
  const clients = [];
  t.after(async () => {
    await gateway.close();
    for (const ws of clients) ws.terminate();
  });
  return {
    gateway, calls, logs, setHealth(value) { health = value; },
    async connect(path = '/', clientOptions = {}) {
      const ws = new WebSocket(`ws://127.0.0.1:${gateway.address().port}${path}`, {
        headers: { Authorization: `Bearer ${TOKEN}` }, ...clientOptions,
      });
      clients.push(ws);
      const observed = observe(ws);
      await once(ws, 'open');
      return observed;
    },
  };
}

function request(gateway, path, { method = 'GET', body, headers = {}, auth = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gateway.address().port, path, method, agent: false,
      headers: { ...(auth ? { Authorization: `Bearer ${TOKEN}` } : {}), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        code: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function rejectedUpgrade(gateway, path, options = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.address().port}${path}`, options);
    ws.on('error', () => {});
    ws.on('unexpected-response', (_req, res) => {
      res.resume();
      ws.terminate();
      resolve(res.statusCode);
    });
    ws.on('open', () => { ws.terminate(); reject(new Error('Unexpectedly accepted upgrade')); });
  });
}

async function fence(ws) {
  const pong = once(ws, 'pong');
  ws.ping();
  await pong;
}

async function reverseServer(t) {
  const accepted = queue();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  server.on('connection', (ws, req) => accepted.push({ ...observe(ws), req }));
  await once(server, 'listening');
  t.after(async () => {
    for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  return { server, accepted, url: `ws://127.0.0.1:${server.address().port}/reverse` };
}

test('HTTP health is unauthenticated, boolean-only, and fails closed', async t => {
  const f = await fixture(t);
  assert.deepEqual(await request(f.gateway, '/healthz?access_token=bad', { auth: false }), {
    code: 200, data: { online: true, good: true },
  });
  f.setHealth({ online: false, good: false, token: TOKEN, native: 'private' });
  assert.deepEqual(await request(f.gateway, '/healthz', { auth: false }), {
    code: 503, data: { online: false, good: false },
  });
  f.setHealth({ online: 'true', good: 1 });
  assert.equal((await request(f.gateway, '/healthz', { auth: false })).code, 503);
  assert.equal(f.calls.length, 0);
});

test('HTTP bearer/query authentication, strict header precedence and routing', async t => {
  const f = await fixture(t);
  for (const headers of [{}, { Authorization: 'Basic abc' }, { Authorization: 'Bearer wrong' },
    { Authorization: `Bearer ${TOKEN} extra` }, { Authorization: `Bearer  ${TOKEN}` },
    { Authorization: [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`] }]) {
    const result = await request(f.gateway, `/?access_token=${TOKEN}`, {
      auth: false, method: 'POST', body: '{}', headers,
    });
    assert.equal(result.code, Object.keys(headers).length === 0 ? 400 : 401);
  }
  assert.equal((await request(f.gateway, '/get_status', { auth: false })).code, 401);
  assert.equal((await request(f.gateway, `/?access_token=${TOKEN}&access_token=${TOKEN}`, {
    auth: false, method: 'POST', body: '{}',
  })).code, 401);
  const query = await request(f.gateway, `/get_status?access_token=${TOKEN}&text=a%20b&n=3`, { auth: false });
  assert.equal(query.code, 200);
  assert.deepEqual(f.calls.at(-1), { action: 'get_status', params: { text: 'a b', n: '3' } });
  const params = { user_id: 123, message: 'local fake only' };
  assert.deepEqual(await request(f.gateway, '/send_private_msg', {
    method: 'POST', body: JSON.stringify(params),
  }), { code: 200, data: { status: 'ok', retcode: 0, data: params } });
  for (const echo of [null, false, 0, '', 'text', { nested: [1, true] }, [1, 2]]) {
    const result = await request(f.gateway, '/', {
      method: 'POST', body: JSON.stringify({ action: 'get_status', params: {}, echo }),
    });
    assert.equal(result.code, 200);
    assert.deepEqual(result.data.echo, echo);
  }
  for (const [path, method] of [['/', 'GET'], ['/a/b', 'POST'], ['/a', 'DELETE']]) {
    assert.equal((await request(f.gateway, path, { method })).code, 404);
  }
});

test('HTTP rejects invalid JSON, invalid shapes and oversized bodies without dispatch', async t => {
  const f = await fixture(t);
  for (const body of ['{', '', 'null', '[]', '{}', '{"action":1}',
    '{"action":"x","params":null}', '{"action":"x","params":[]}']) {
    const result = await request(f.gateway, '/', { method: 'POST', body });
    assert.equal(result.code, 400);
    assert.equal(result.data.retcode, 1400);
  }
  const oversized = await request(f.gateway, '/', {
    method: 'POST', body: JSON.stringify({ action: 'x', params: { data: 'x'.repeat(256 * 1024) } }),
  });
  assert.equal(oversized.code, 413);
  assert.equal(oversized.data.retcode, 1400);
  assert.equal(f.calls.length, 0);
  assert.equal((await request(f.gateway, '/get_status')).code, 200);
});

test('WS authentication, supported paths and exact same-origin browser policy', async t => {
  const f = await fixture(t);
  assert.equal(await rejectedUpgrade(f.gateway, '/'), 401);
  assert.equal(await rejectedUpgrade(f.gateway, `/?access_token=${TOKEN}`, {
    headers: { Authorization: 'Bearer wrong' },
  }), 401);
  const headers = { Authorization: `Bearer ${TOKEN}` };
  assert.equal(await rejectedUpgrade(f.gateway, '/unknown', { headers }), 404);
  assert.equal(await rejectedUpgrade(f.gateway, '//', { headers }), 404);
  for (const origin of ['null', 'http://evil.invalid', 'https://127.0.0.1',
    'http://localhost', `http://127.0.0.1:${f.gateway.address().port + 1}`]) {
    assert.equal(await rejectedUpgrade(f.gateway, '/', { headers, origin }), 403);
  }
  const same = await f.connect('/', { origin: `http://127.0.0.1:${f.gateway.address().port}` });
  assert.equal((await same.inbox.next()).meta_event_type, 'lifecycle');
  const query = await f.connect(`/api/?access_token=${TOKEN}`, { headers: {} });
  query.ws.send(JSON.stringify({ action: 'get_status', echo: ['query-auth'] }));
  assert.deepEqual((await query.inbox.next()).echo, ['query-auth']);
  for (const path of ['/api', '/event', '/event/']) {
    const client = await f.connect(path); // Non-browser clients omit Origin.
    if (path.startsWith('/event')) assert.equal((await client.inbox.next()).sub_type, 'connect');
  }
});

test('WS universal/api/event routing, lifecycle, heartbeat and write-only publication semantics', async t => {
  const f = await fixture(t, { config: { heartbeatMs: 40 } });
  const event = { post_type: 'message', message_id: 9, message: 'fake test event' };
  assert.equal(await f.gateway.publish(event), false); // Caller must retain it; no sink/queue here.
  const api = await f.connect('/api/');
  assert.equal(await f.gateway.publish(event), false); // API-only connections are not sinks.
  const universal = await f.connect('/');
  const events = await f.connect('/event/');
  for (const client of [universal, events]) {
    const lifecycle = await client.inbox.next(value => value.meta_event_type === 'lifecycle');
    assert.deepEqual(Object.keys(lifecycle).sort(),
      ['meta_event_type', 'post_type', 'self_id', 'sub_type', 'time'].sort());
    assert.equal(lifecycle.sub_type, 'connect');
    assert.equal(lifecycle.self_id, 12345);
    assert.equal(lifecycle.post_type, 'meta_event');
    assert.equal(Number.isInteger(lifecycle.time), true);
  }
  assert.equal(await f.gateway.publish(event), true); // ws callback success, not app delivery.
  assert.deepEqual(await universal.inbox.next(value => value.post_type === 'message'), event);
  assert.deepEqual(await events.inbox.next(value => value.post_type === 'message'), event);
  for (const client of [universal, api]) {
    client.ws.send(JSON.stringify({ action: 'echo', params: { answer: 42 }, echo: { nested: null } }));
    assert.deepEqual(await client.inbox.next(value => value.retcode === 0), {
      status: 'ok', retcode: 0, data: { answer: 42 }, echo: { nested: null },
    });
  }
  const before = f.calls.length;
  events.ws.send(JSON.stringify({ action: 'ignored', echo: 1 }));
  await fence(events.ws);
  assert.equal(f.calls.length, before);
  const heartbeat = await universal.inbox.next(value => value.meta_event_type === 'heartbeat');
  assert.equal(heartbeat.interval, 40);
  assert.equal(heartbeat.status.online, true);
  assert.equal(heartbeat.status.good, true);
  await fence(api.ws);
  assert.deepEqual(api.inbox.items, []); // No lifecycle, heartbeat, or published event on /api.
  assert.equal(universal.inbox.items.some(value => value.meta_event_type === 'lifecycle'), false);
});

test('WS JSON errors, any JSON echo, dispatch isolation and binary/payload rejection', async t => {
  const f = await fixture(t, { dispatch: async req => {
    if (req.action === 'fail') throw new Error(`PRIVATE ${TOKEN} message-body`);
    return ok(req);
  } });
  const { ws, inbox } = await f.connect('/api');
  ws.send('{');
  assert.equal((await inbox.next()).retcode, 1400);
  ws.send('[]');
  assert.equal((await inbox.next()).retcode, 1400);
  for (const echo of [null, false, 0, '', [1, { x: true }], { nested: ['a'] }]) {
    ws.send(JSON.stringify({ action: 'fail', echo }));
    const error = await inbox.next();
    assert.equal(error.retcode, 1500);
    assert.deepEqual(error.echo, echo);
  }
  ws.send(JSON.stringify({ action: 'ok', echo: 'still-alive' }));
  assert.equal((await inbox.next()).echo, 'still-alive');
  const httpFailure = await request(f.gateway, '/', {
    method: 'POST', body: JSON.stringify({ action: 'fail', echo: [] }),
  });
  assert.equal(httpFailure.data.retcode, 1500);
  assert.deepEqual(httpFailure.data.echo, []);
  assert.equal(JSON.stringify(f.logs).includes(TOKEN), false);
  assert.equal(JSON.stringify(f.logs).includes('message-body'), false);
  const count = f.calls.length;
  const binary = await f.connect('/api');
  const closed = once(binary.ws, 'close');
  binary.ws.send(Buffer.from('{"action":"binary"}'));
  assert.equal((await closed)[0], 1003);
  const large = await f.connect('/api');
  const tooLarge = once(large.ws, 'close');
  large.ws.send('x'.repeat(256 * 1024 + 1));
  assert.equal((await tooLarge)[0], 1009);
  assert.equal(f.calls.length, count);
});

test('WS per-socket and shared HTTP/WS global concurrency are bounded and recover', async t => {
  const started = queue();
  const releases = [];
  let hold = true;
  const f = await fixture(t, { dispatch: req => {
    started.push(req);
    if (!hold) return ok(req);
    return new Promise(resolve => releases.push(() => resolve(ok(req))));
  } });
  const clients = await Promise.all(Array.from({ length: 5 }, () => f.connect('/api')));
  for (let i = 0; i < 8; i++) clients[0].ws.send(JSON.stringify({ action: 'hold', echo: i }));
  for (let i = 0; i < 8; i++) await started.next();
  clients[0].ws.send(JSON.stringify({ action: 'overflow', echo: 'socket-full' }));
  assert.equal((await clients[0].inbox.next()).retcode, 1503);
  for (let socket = 1; socket < 4; socket++) {
    for (let i = 0; i < 8; i++) clients[socket].ws.send(JSON.stringify({ action: 'hold', echo: i }));
  }
  for (let i = 0; i < 24; i++) await started.next();
  clients[4].ws.send(JSON.stringify({ action: 'overflow', echo: 'global-full' }));
  const busy = await clients[4].inbox.next();
  assert.equal(busy.retcode, 1503);
  assert.equal(busy.echo, 'global-full');
  const httpBusy = await request(f.gateway, '/', {
    method: 'POST', body: JSON.stringify({ action: 'overflow', echo: { busy: true } }),
  });
  assert.equal(httpBusy.code, 503);
  assert.equal(httpBusy.data.retcode, 1503);
  assert.deepEqual(httpBusy.data.echo, { busy: true });
  assert.equal(f.calls.length, 32);
  hold = false;
  for (const release of releases) release();
  for (const client of clients.slice(0, 4)) {
    for (let i = 0; i < 8; i++) assert.equal((await client.inbox.next()).retcode, 0);
  }
  assert.equal((await request(f.gateway, '/recovered')).data.retcode, 0);
});

test('in-flight HTTP dispatches consume the same 32 global slots as WebSocket actions', async t => {
  const started = queue();
  const releases = [];
  const f = await fixture(t, { dispatch: req => {
    started.push(req);
    return new Promise(resolve => releases.push(() => resolve(ok(req))));
  } });
  const pending = Array.from({ length: 32 }, (_, i) => request(f.gateway, '/', {
    method: 'POST', body: JSON.stringify({ action: 'held_http', echo: i }),
  }));
  // Attach handlers immediately, including on failure paths, to avoid orphaned
  // request rejections while teardown destroys outstanding local TCP sockets.
  const completed = Promise.allSettled(pending);
  t.after(() => { for (const release of releases) release(); });
  for (let i = 0; i < 32; i++) await started.next();
  const client = await f.connect('/api');
  client.ws.send(JSON.stringify({ action: 'overflow', echo: false }));
  const busy = await client.inbox.next();
  assert.equal(busy.retcode, 1503);
  assert.equal(busy.echo, false);
  assert.equal((await request(f.gateway, '/also_full')).code, 503);
  assert.equal(f.calls.length, 32);
  for (const release of releases) release();
  for (const result of await completed) {
    assert.equal(result.status, 'fulfilled');
    assert.equal(result.value.data.retcode, 0);
  }
});

test('connection cap, outbound 1 MiB bound, and ping/pong dead-link detection', async t => {
  const f = await fixture(t, { config: { maxConnections: 1, heartbeatMs: 25 } });
  const first = await f.connect('/');
  await first.inbox.next(value => value.meta_event_type === 'lifecycle');
  assert.equal(await rejectedUpgrade(f.gateway, '/', {
    headers: { Authorization: `Bearer ${TOKEN}` },
  }), 503);
  const closed = once(first.ws, 'close');
  assert.equal(await f.gateway.publish({ data: 'x'.repeat(1024 * 1024) }), false);
  await closed;
  // The closed peer frees the only slot. Clients that do not pong are killed.
  const dead = await f.connect('/', { autoPong: false });
  const deadClosed = once(dead.ws, 'close');
  await dead.inbox.next(value => value.meta_event_type === 'heartbeat');
  assert.equal((await deadClosed)[0], 1006);
});

test('reverse universal headers, routing, reconnect, no replay queue and shutdown', async t => {
  const r = await reverseServer(t);
  const f = await fixture(t, { config: {
    reverseUrl: r.url, reverseToken: 'reverse-only-token', heartbeatMs: 40, maxConnections: 1,
  } });
  const first = await r.accepted.next();
  assert.equal(first.req.headers['x-self-id'], '12345');
  assert.equal(first.req.headers['x-client-role'], 'Universal');
  assert.equal(first.req.headers.authorization, 'Bearer reverse-only-token');
  assert.equal(first.req.headers['sec-websocket-extensions'], undefined);
  assert.equal((await first.inbox.next()).sub_type, 'connect');
  first.ws.send(JSON.stringify({ action: 'reverse_action', echo: { reverse: [1] } }));
  assert.deepEqual((await first.inbox.next(value => value.retcode === 0)).echo, { reverse: [1] });
  const local = await f.connect('/api'); // Reverse does not consume the inbound cap.
  assert.equal(await rejectedUpgrade(f.gateway, '/api', {
    headers: { Authorization: `Bearer ${TOKEN}` },
  }), 503);
  assert.equal((await first.inbox.next(value => value.meta_event_type === 'heartbeat')).interval, 40);
  const event = { post_type: 'notice', notice_type: 'test', marker: 'before-disconnect' };
  assert.equal(await f.gateway.publish(event), true);
  assert.deepEqual(await first.inbox.next(value => value.marker === event.marker), event);
  const firstClosed = once(first.ws, 'close');
  first.ws.close();
  await firstClosed;
  assert.equal(await f.gateway.publish({ marker: 'disconnected-not-retained' }), false);
  const second = await r.accepted.next();
  assert.equal((await second.inbox.next()).sub_type, 'connect');
  await fence(second.ws);
  assert.equal(second.inbox.items.some(value => value.marker), false);
  assert.equal(f.calls.filter(value => value.action === 'reverse_action').length, 1);
  const shutdown = once(second.ws, 'close');
  await f.gateway.close();
  await shutdown;
  assert.equal(local.ws.readyState, WebSocket.CLOSED);
  assert.equal(await f.gateway.publish(event), false);
  // Observe for multiple reconnect intervals: close must cancel every timer.
  await assert.rejects(r.accepted.next(() => true, 120), /Timed out/);
  assert.equal(f.gateway.address(), null);
  await f.gateway.close(); // Idempotent.
});

test('empty inbound/reverse tokens explicitly disable auth and reverse handshake errors reconnect', async t => {
  const accepted = queue();
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  let attempts = 0;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    attempts++;
    if (attempts === 1) {
      socket.end('HTTP/1.1 503 Busy\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => accepted.push({ ...observe(ws), req }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    await new Promise(resolve => server.close(resolve));
  });
  const f = await fixture(t, { config: {
    accessToken: '', reverseToken: '', reverseUrl: `ws://127.0.0.1:${server.address().port}/`,
  } });
  const peer = await accepted.next();
  assert.equal(attempts, 2);
  assert.equal(peer.req.headers.authorization, undefined);
  assert.equal((await peer.inbox.next()).sub_type, 'connect');
  assert.equal((await request(f.gateway, '/get_status', { auth: false })).code, 200);
  const inbound = await f.connect('/api', { headers: {} });
  inbound.ws.send(JSON.stringify({ action: 'unauthenticated', echo: 9 }));
  assert.equal((await inbound.inbox.next()).echo, 9);
});

test('shutdown safely aborts reverse sockets still handshaking', async t => {
  const upgraded = queue();
  const server = http.createServer();
  const peers = new Set();
  server.on('upgrade', (_req, socket) => {
    peers.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => peers.delete(socket));
    upgraded.push(true); // Intentionally never answer the handshake.
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of peers) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const f = await fixture(t, { config: { reverseUrl: `ws://127.0.0.1:${server.address().port}/` } });
  await upgraded.next();
  const before = performance.now();
  await f.gateway.close();
  assert.ok(performance.now() - before < 1500);
  assert.equal(f.logs.some(([code]) => code === 'transport_reverse_error'), true);
});

test('reverse constructor failures are contained, reconnect stops after close', async t => {
  const f = await fixture(t, { config: { reverseUrl: 'not-a-websocket-url', reconnectMs: 10 } });
  assert.equal((await request(f.gateway, '/get_status')).code, 200);
  assert.equal(f.logs.some(([code]) => code === 'transport_reverse_constructor_failed'), true);
  await f.gateway.close();
  const count = f.logs.length;
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(f.logs.length, count);
});

test('close bounds uncooperative peers and does not wait for dispatcher completion', async t => {
  const started = queue();
  let release;
  const f = await fixture(t, { dispatch: req => {
    started.push(req);
    return new Promise(resolve => { release = () => resolve(ok(req)); });
  } });
  const client = await f.connect('/api');
  client.ws.send(JSON.stringify({ action: 'held' }));
  await started.next();
  client.ws._socket.pause(); // Real TCP peer stops reading, including close frames.
  const start = performance.now();
  await f.gateway.close();
  assert.ok(performance.now() - start < 1500);
  assert.equal(f.gateway.address(), null);
  release(); // A late completion must not send or create an unhandled rejection.
  client.ws._socket.resume();
});
