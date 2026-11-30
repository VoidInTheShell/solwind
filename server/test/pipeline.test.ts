import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, createHmac } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { ContractStore } from '../src/store/contract-store.ts';
import { NativeClient } from '../src/native/client.ts';
import { ContractNative, NativeMediaError } from '../src/native/port.ts';
import { NativeError } from '../src/native/client.ts';
import { TextEventConverter } from '../src/inbound/converter.ts';
import { endpoint as converterEndpoint, message as nativeMessage } from './support/onebot/fakes.ts';
import { Intake } from '../src/pipeline/intake.ts';
import { startEndpointDelivery } from '../src/transport/contract-endpoint.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import type { EndpointConfig } from '../src/contract/config.ts';
import type { EventConverter } from '../src/contract/store.ts';

const event = { time: 1, self_id: 1, post_type: 'meta_event' as const, meta_event_type: 'lifecycle' as const, sub_type: 'connect' as const };
function endpoint(id: string, patch: Partial<EndpointConfig> = {}): EndpointConfig {
  return { id, name: id, enabled: true, type: 'wsServer', host: '127.0.0.1', port: 0, path: '/',
    url: '', accessToken: '', allowQueryToken: false, messageFormat: 'array', reportSelfMessage: false,
    heartbeatIntervalMs: 0, reconnectIntervalMs: 10, role: 'Universal', enableWebSocket: true,
    maxPayloadBytes: 0, maxConnections: 32, post: { timeoutMs: 100, secret: 'fixture-secret', quickOperation: false },
    outbox: { maxMB: 16, onFull: 'drop_oldest', whileDisabled: 'skip' },
    compat: { identity: 'solwind', voiceFormat: 'inherit' }, ...patch } as EndpointConfig;
}
async function fixture(t: test.TestContext, endpoints = [endpoint('fixture_a')]) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-'));
  const path = join(dir, 'store.sqlite');
  let store = new ContractStore({ path });
  const upstream = await createFakeAgentWechat();
  const native = new ContractNative(new NativeClient(upstream));
  let conversions = 0;
  const converter: EventConverter = {
    async prepare(event) { assert.equal(store.cursor('onebot-fixture').persisted, event.cursor === '1' ? '0' : store.cursor('onebot-fixture').persisted); return { event }; },
    convert() { conversions++; return [event]; },
  };
  const makeIntake = () => new Intake({ dbId: 'fixture', store, native, converter, endpoints: () => endpoints,
    newestCursor: () => native.newestCursor(), stream: (after, signal, connected) => native.watch(after, signal, connected), reconnectBackoffMs: [10] });
  const intake = makeIntake();
  t.after(async () => { await intake.stop(); await upstream.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { intake, native, upstream, get store() { return store; }, endpoints, conversions: () => conversions,
    reopen() { store.close(); store = new ContractStore({ path }); return makeIntake(); } };
}
const committed = (cursor: string) => ({ cursor, kind: 'message.committed', createdAt: new Date().toISOString(),
  data: { messageId: 'fixture_message_' + cursor, threadId: 'wxid_fixture_peer', origin: 'catchup', direction: 'incoming' } });
const dispatcher = { async invoke(request: { echo?: unknown }) { return { status: 'ok' as const, retcode: 0, data: null, echo: request.echo }; } };

test('idle metadata tail commits and ACKs without another event; failed ACK recovers before reconnect', async t => {
  const f = await fixture(t);
  const original = f.native.ack.bind(f.native);
  let calls = 0;
  const recovered = Promise.withResolvers<void>();
  f.native.ack = async (consumer, request) => {
    assert.equal(f.store.cursor(consumer).persisted, '3');
    assert.equal(request.cursor, '3');
    if (++calls === 1) throw new NativeError('request_failed');
    const result = await original(consumer, request); recovered.resolve(); return result;
  };
  for (let i = 0; i < 3; i++) f.upstream.control.emit('metadata.changed', {});
  void f.intake.start();
  await Promise.race([recovered.promise, delayFailure(3000)]);
  await f.intake.stop();
  assert.equal(f.store.cursor(f.intake.consumer).acked, '3');
  assert.equal(calls, 2);
  assert.equal(f.conversions(), 0);
});

function delayFailure(ms: number): Promise<never> {
  return new Promise((_resolve, reject) => { const timer = setTimeout(() => reject(new Error('intake stalled')), ms); timer.unref(); });
}

test('a message behind 1000 metadata events reaches the fake backend within seconds', async t => {
  const received = Promise.withResolvers<string>();
  const server = createServer((req, res) => {
    let body = ''; req.on('data', chunk => body += chunk);
    req.on('end', () => { received.resolve(body); res.end(); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const ep = endpoint('fixture_backlog', { type: 'httpPost', policy: converterEndpoint().policy,
    url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
  const f = await fixture(t, [ep]);
  const delivery = await startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1,
    status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
  try {
    f.intake.options.converter = new TextEventConverter(f.native, f.store,
      { serverId: 'fixture_server', accountId: f.upstream.accountId, ownUsername: 'wxid_fixture_self' });
    f.intake.options.onCommitted = ids => { if (ids.length) void delivery.flush(); };
    for (let i = 0; i < 1000; i++) f.upstream.control.emit('metadata.changed', {});
    f.upstream.control.commitMessage(nativeMessage({ id: 'fixture_backlog_message', accountId: f.upstream.accountId }), 'catchup');
    const start = performance.now();
    void f.intake.start();
    const payload = JSON.parse(await Promise.race([received.promise, delayFailure(5000)]));
    t.diagnostic('fake backend message latency ms: ' + Math.round(performance.now() - start));
    assert.equal(payload.wechat.message_id, 'fixture_backlog_message');
    await f.intake.stop();
  } finally {
    await delivery.close(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('buffered metadata cannot advance past a failed message; replay delivers it once', async t => {
  const f = await fixture(t);
  const prepare = f.intake.options.converter.prepare;
  let attempts = 0;
  f.intake.options.converter.prepare = async event => {
    if (++attempts === 1) throw new NativeError('request_failed');
    return prepare(event);
  };
  f.upstream.control.emit('metadata.changed', {});
  f.upstream.control.emit('message.committed', committed('2').data);
  f.upstream.control.emit('metadata.changed', {});
  const done = Promise.withResolvers<void>();
  const ack = f.native.ack.bind(f.native);
  f.native.ack = async (consumer, request) => {
    const result = await ack(consumer, request);
    if (request.cursor === '3') done.resolve();
    return result;
  };
  void f.intake.start();
  await Promise.race([done.promise, delayFailure(3000)]);
  await f.intake.stop();
  assert.equal(attempts, 2);
  assert.equal(f.store.pending('fixture_a', 10).length, 1);
  assert.equal(f.store.cursor(f.intake.consumer).acked, '3');
});

test('intake commits all endpoint queues before ACK and replay after commit/ACK crash does not convert twice', async t => {
  const f = await fixture(t, [endpoint('fixture_a'), endpoint('fixture_b')]);
  const ack = f.native.ack.bind(f.native);
  f.native.ack = async (consumer, request) => {
    assert.equal(f.store.cursor(consumer).persisted, request.cursor);
    assert.equal(f.store.pending('fixture_a', 10).length, 1);
    assert.equal(f.store.pending('fixture_b', 10).length, 1);
    throw new Error('simulated crash before ACK');
  };
  await assert.rejects(f.intake.accept(committed('1')));
  assert.equal(f.store.cursor(f.intake.consumer).acked, '0');
  f.native.ack = ack;
  const restarted = f.reopen();
  await restarted.accept(committed('1'));
  assert.equal(f.conversions(), 2);
  assert.equal(f.store.pending('fixture_a', 10).length, 1);
  assert.equal(f.store.cursor(restarted.consumer).acked, '1');
});

test('unknown kinds ACK; updated refreshes without repush; disabled keep/skip is per endpoint', async t => {
  const f = await fixture(t, [endpoint('fixture_a'), endpoint('fixture_skip', { enabled: false }),
    endpoint('fixture_keep', { enabled: false, outbox: { maxMB: 16, onFull: 'drop_oldest', whileDisabled: 'keep' } })]);
  await f.intake.accept(committed('1'));
  await f.intake.accept({ ...committed('2'), kind: 'message.updated' });
  await f.intake.accept({ ...committed('3'), kind: 'future.event', data: null });
  assert.equal(f.store.pending('fixture_a', 10).length, 1);
  assert.equal(f.store.pending('fixture_keep', 10).length, 1);
  assert.equal(f.store.pending('fixture_skip', 10).length, 0);
  assert.equal(f.store.cursor(f.intake.consumer).acked, '3');
});

test('expired SSE stops unhealthy; explicit skip logs range and resumes from newest', async t => {
  const f = await fixture(t);
  f.upstream.control.expireCursor();
  await f.intake.start();
  assert.equal(f.intake.snapshot().pipeline, 'cursor_expired');
  assert.equal(f.intake.snapshot().healthy, false);
  let range: unknown;
  f.intake.options.log = (_code, value) => { range = value; };
  const skipped = await f.intake.skipToLatest();
  assert.deepEqual(range, skipped);
  assert.equal(skipped.from, '0');
  assert.equal(f.store.cursor(f.intake.consumer).acked, skipped.to);
  await f.intake.stop();
});

test('drop_oldest does not hold upstream ACK or the other endpoint', async t => {
  const f = await fixture(t, [endpoint('fixture_a'), endpoint('fixture_b')]);
  f.intake.options.converter.convert = (_prepared, ep) => [{ ...event, fixture: ep.id === 'fixture_a' ? 'x'.repeat(9 * 1024 * 1024) : '' } as typeof event];
  await f.intake.accept(committed('1'));
  await f.intake.accept(committed('2'));
  assert.equal(f.store.pending('fixture_a', 10).length, 1);
  assert.equal(f.store.outboxDropped('fixture_a'), 1);
  assert.equal(f.store.pending('fixture_b', 10).length, 2);
  assert.equal(f.intake.snapshot().cursor.acked, '2');
});

test('POST signs payload and ignores quick operation; restart never reclaims unknown', async t => {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      assert.equal(req.headers['x-signature'], 'sha1=' + createHmac('sha1', 'fixture-secret').update(body).digest('hex'));
      bodies.push(body); res.end('{"reply":"must not run"}');
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const ep = endpoint('fixture_post', { type: 'httpPost', url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
  const f = await fixture(t, [ep]);
  await f.intake.accept(committed('1'));
  const row = f.store.pending(ep.id, 1)[0];
  f.store.claimPost(ep.id, row.id, createHash('sha256').update(row.payload).digest('hex'));
  const restarted = f.reopen();
  const start = () => startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1, status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
  let runtime = await start();
  await runtime.flush(); await runtime.close();
  assert.equal(bodies.length, 0);
  await restarted.accept(committed('2'));
  runtime = await start();
  await runtime.flush(); await runtime.close();
  assert.equal(bodies.length, 1);
});

test('offline endpoint retains its own queue while forward WS delivers and dispatches with endpoint identity', async t => {
  const a = endpoint('fixture_a'), b = endpoint('fixture_b');
  const f = await fixture(t, [a, b]);
  const identities: unknown[] = [];
  const start = (ep: EndpointConfig) => startEndpointDelivery({ endpoint: ep, store: f.store, selfId: 1,
    defaultMaxPayloadBytes: 1024 * 1024, status: () => ({}), dispatcher: { async invoke(request, identity) { identities.push(identity); return dispatcher.invoke(request); } } });
  const ra = await start(a), rb = await start(b);
  t.after(async () => { await ra.close(); await rb.close(); });
  const ws = new WebSocket('ws://127.0.0.1:' + rb.address()!.port);
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const pushed = once(ws, 'message');
  await f.intake.accept(committed('1'));
  await rb.flush(); await ra.flush(); await pushed;
  assert.equal(f.store.pending(a.id, 10).length, 1);
  assert.equal(f.store.pending(b.id, 10).length, 0);
  const response = once(ws, 'message'); ws.send(JSON.stringify({ action: 'get_status', echo: 'fixture_echo' })); await response;
  assert.deepEqual(identities, [{ kind: 'endpoint', endpointId: b.id }]);
  assert.equal(f.store.cursor(f.intake.consumer).acked, '1');
});

test('reverse WS reconnects to deliver pending without replaying API requests', async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const ep = endpoint('fixture_reverse', { type: 'wsClient', url: 'ws://127.0.0.1:' + (server.address() as { port: number }).port });
  const f = await fixture(t, [ep]);
  let calls = 0;
  const first = once(server, 'connection');
  const runtime = await startEndpointDelivery({ endpoint: ep, store: f.store, selfId: 1, defaultMaxPayloadBytes: 1024 * 1024,
    status: () => ({}), dispatcher: { async invoke(request) { calls++; return dispatcher.invoke(request); } } });
  t.after(async () => { await runtime.close(); for (const ws of server.clients) ws.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const [ws] = await first;
  const response = once(ws, 'message'); ws.send('{"action":"get_status"}'); await response;
  const next = once(server, 'connection'); ws.terminate();
  const [reconnected] = await next;
  await f.intake.accept(committed('1'));
  const pushed = once(reconnected, 'message'); await runtime.flush(); await pushed;
  assert.equal(calls, 1);
});

test('NativePort normalizes send omission and nullable clientId, keeps empty cards, uses fresh login keys and typed media recovery', async t => {
  const f = await fixture(t);
  f.upstream.control.fault({ path: '/sends', method: 'POST', body: { accountId: f.upstream.accountId, id: 'fixture_send', destination: 'wxid_fixture_peer', state: 'accepted', clientId: null }, status: 200 });
  const send = await f.native.send({ text: 'fixture', threadId: 'wxid_fixture_peer' }, { 'Idempotency-Key': 'fixture-key' });
  assert.equal('localMessageId' in send && send.localMessageId, null);
  await f.native.login({}, { 'Idempotency-Key': 'ignored' }); await f.native.login({}, { 'Idempotency-Key': 'ignored' });
  const logins = f.upstream.requests.filter(r => r.path.endsWith('login-attempts'));
  assert.notEqual(logins[0].headers['idempotency-key'], logins[1].headers['idempotency-key']);
  for (const [status, code, recovery] of [[503, 'media_queue_full', 'backoff'], [410, 'media_cancelled', 'stop'], [409, 'media_job_not_retryable', 'stop']] as const) {
    f.upstream.control.fault({ path: '/jobs/fixture_job', status, code });
    await assert.rejects(f.native.job('fixture_job'), (error: unknown) => error instanceof NativeMediaError && error.failure.recovery === recovery);
  }
  f.upstream.control.seed({ groups: [{ id: 'fixture_room@chatroom', roomId: 'fixture_room@chatroom' }], members: { 'fixture_room@chatroom': [{ id: 'wxid_fixture_peer', username: 'wxid_fixture_peer', nickname: 'Fixture', roomDisplayName: '', displayName: '', alias: null }] } });
  assert.equal((await f.native.members('fixture_room@chatroom')).items.length, 1);
  f.native.mediaBackoffMs = [1, 1];
  f.upstream.control.fault({ method: 'POST', path: '/messages/fixture_media/media-transfers', status: 503, code: 'media_queue_full' });
  f.upstream.control.fault({ method: 'POST', path: '/messages/fixture_media/media-transfers', status: 200, body: { id: 'fixture_job', kind: 'download' } });
  assert.equal((await f.native.transfer('fixture_media', { messageId: 'fixture_media' })).id, 'fixture_job');
  assert.equal(f.upstream.requests.filter(r => r.path.endsWith('/fixture_media/media-transfers')).length, 2);
});

test('committed rows trigger delivery immediately with the real converter and a long retry interval', async t => {
  const received = Promise.withResolvers<string>();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => { received.resolve(body); res.end(); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const ep = endpoint('fixture_real', { type: 'httpPost', policy: converterEndpoint().policy,
    reconnectIntervalMs: 60_000, url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
  const f = await fixture(t, [ep]);
  const binding = { serverId: 'fixture_server', accountId: f.upstream.accountId, ownUsername: 'wxid_fixture_self' };
  f.intake.options.converter = new TextEventConverter(f.native, f.store, binding);
  f.upstream.control.seed({ messages: [nativeMessage({ accountId: f.upstream.accountId, id: 'fixture_message_1' })] });
  const runtime = await startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1,
    status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
  try {
    await runtime.flush(); // Initial empty drain has completed; only the hook can deliver before 60 s.
    const notified: string[][] = [];
    f.intake.options.onCommitted = ids => {
      notified.push(ids);
      if (ids.includes(ep.id)) void runtime.flush();
    };
    await f.intake.accept({ ...committed('1'), data: { ...committed('1').data, origin: 'live' } });
    const payload = JSON.parse(await Promise.race([
      received.promise, new Promise<never>((_resolve, reject) => { const timer = setTimeout(() => reject(new Error('commit notification did not deliver')), 2000); timer.unref(); }),
    ]));
    assert.equal(payload.post_type, 'message');
    assert.equal(payload.wechat.message_id, 'fixture_message_1');
    assert.equal(payload.wechat.server_id, '18446744073709551615');
    assert.deepEqual(notified, [[ep.id]]);
    assert.equal(f.store.cursor(f.intake.consumer).acked, '1');
  } finally { await runtime.close(); }
});

test('connection-refused POST keeps all rows pending, persists not_sent across restart and delivers after recovery', async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  const ep = endpoint('fixture_offline', { type: 'httpPost', reconnectIntervalMs: 60_000, url: 'http://127.0.0.1:' + port });
  const f = await fixture(t, [ep]);
  await f.intake.accept(committed('1')); await f.intake.accept(committed('2'));
  const attempts: number[] = [];
  const claim = f.store.claimPost.bind(f.store);
  f.store.claimPost = (...args) => { attempts.push(args[1]); return claim(...args); };
  const start = () => startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1,
    status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
  let runtime = await start(); await runtime.flush(); await runtime.close();
  assert.equal(f.store.pending(ep.id, 10).length, 2);
  assert.equal(new Set(attempts).size, 1); // Stop round on first unreachable row.
  const restarted = f.reopen();
  const bodies: unknown[] = [];
  server.on('request', (req, res) => { let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => { bodies.push(JSON.parse(body)); res.end(); }); });
  server.listen(port, '127.0.0.1'); await once(server, 'listening');
  try {
    runtime = await start(); await runtime.flush(); await runtime.close();
    assert.equal(bodies.length, 2);
    assert.equal(f.store.pending(ep.id, 10).length, 0);
    assert.equal(f.store.cursor(restarted.consumer).acked, '2');
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('POST disconnected or timed out after bytes and non-2xx responses remain terminal and never replay', async t => {
  for (const outcome of ['disconnected', 'timeout', 'rejected']) {
    let requests = 0;
    const server = createServer((req, res) => {
      requests++;
      req.resume();
      req.on('end', () => {
        if (outcome === 'rejected') { res.writeHead(503); res.end(); }
        else if (outcome === 'disconnected') req.socket.destroy();
      });
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const ep = endpoint('fixture_uncertain', { type: 'httpPost', reconnectIntervalMs: 60_000,
      url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
    const f = await fixture(t, [ep]);
    await f.intake.accept(committed('1'));
    const start = () => startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1,
      status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
    try {
      let runtime = await start(); await runtime.flush(); await runtime.close();
      assert.equal(f.store.pending(ep.id, 10).length, 0);
      f.reopen();
      runtime = await start(); await runtime.flush(); await runtime.close();
      assert.equal(requests, 1);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});

test('vanished prepare resources are logged and ACKed without rows; transient failures retain the cursor', async t => {
  const f = await fixture(t);
  const logs: unknown[] = [];
  f.intake.options.log = (code, detail) => logs.push({ code, detail });
  let cursor = 0;
  for (const failure of [new NativeError('not_found', 404), new NativeError('media_cancelled', 410), new NativeError('message_recalled', 409)]) {
    f.intake.options.converter.prepare = async () => { throw failure; };
    await f.intake.accept(committed(String(++cursor)));
    assert.equal(f.store.cursor(f.intake.consumer).acked, String(cursor));
  }
  assert.equal(logs.length, 3);
  assert.deepEqual(logs[0], { code: 'intake_resource_gone', detail: { cursor: '1', code: 'not_found' } });
  assert.equal(f.store.pending('fixture_a', 10).length, 0);
  for (const failure of [new NativeError('operation_failed', 503), new NativeError('timeout'), new NativeError('request_failed')]) {
    f.intake.options.converter.prepare = async () => { throw failure; };
    await assert.rejects(f.intake.accept(committed('4')));
    assert.equal(f.store.cursor(f.intake.consumer).persisted, '3');
  }
});

test('a commit during an in-flight delivery triggers another drain without the retry timer', async t => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let releaseFirst: (() => void) | undefined;
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume(); req.on('end', () => {
      if (++requests === 1) { releaseFirst = () => res.end(); first.resolve(); }
      else { res.end(); second.resolve(); }
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const ep = endpoint('fixture_notify', { type: 'httpPost', reconnectIntervalMs: 60_000,
    post: { timeoutMs: 3000, secret: '', quickOperation: false },
    url: 'http://127.0.0.1:' + (server.address() as { port: number }).port });
  const f = await fixture(t, [ep]);
  const runtime = await startEndpointDelivery({ endpoint: ep, store: f.store, dispatcher, selfId: 1,
    status: () => ({}), defaultMaxPayloadBytes: 1024 * 1024 });
  try {
    await runtime.flush();
    f.intake.options.onCommitted = () => { void runtime.flush(); };
    await f.intake.accept(committed('1')); await first.promise;
    await f.intake.accept(committed('2')); releaseFirst!();
    await Promise.race([second.promise, new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('second committed row stalled')), 2000); timer.unref();
    })]);
    await runtime.flush();
    assert.equal(f.store.pending(ep.id, 10).length, 0);
    assert.equal(requests, 2);
  } finally { await runtime.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('consume logs safe code and attempt for each transient failure before retrying', async t => {
  const f = await fixture(t);
  const logs: unknown[] = [];
  f.intake.options.log = (code, detail) => logs.push({ code, detail });
  let tries = 0;
  f.intake.options.stream = async function* () {
    tries++;
    if (tries <= 2) throw new NativeError('request_failed');
    throw new NativeError('event_cursor_expired', 410);
  };
  await f.intake.start();
  assert.deepEqual(logs, [
    { code: 'intake_error', detail: { code: 'request_failed', attempt: 1 } },
    { code: 'intake_error', detail: { code: 'request_failed', attempt: 2 } },
    { code: 'intake_error', detail: { code: 'event_cursor_expired', attempt: 3 } },
  ]);
  assert.equal(f.intake.state, 'cursor_expired');
});
