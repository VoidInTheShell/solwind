import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { NativeClient, NativeError } from '../src/native/client.ts';
import { ManagerNative, ManagerNativeError } from '../src/native/manager-client.ts';

const accountId = 'test-account';
const token = 'private-test-token';
const root = `/v1/accounts/${accountId}`;
const sendIntent = { id: 'send-1', accountId, destination: 'peer', state: 'accepted' };
const message = { id: 'message-1', accountId, threadId: 'thread-1', senderId: 'sender-1', serverId: '18446744073709551615' };
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};
const frame = (n, extra = {}) => `id: ${n}\ndata: ${JSON.stringify({ cursor: String(n), kind: 'message.committed', createdAt: '2026-01-02T03:04:05Z', data: { messageId: 'm', threadId: 'peer', origin: 'live', direction: 'incoming' }, ...extra })}\n\n`;
const stream = res => res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
const body = async req => {
  let result = '';
  for await (const chunk of req) result += chunk;
  return JSON.parse(result);
};
const code = (expected, status) => error => {
  assert.ok(error instanceof NativeError);
  assert.equal(error.code, expected);
  if (status !== undefined) assert.equal(error.status, status);
  return true;
};

async function fake(t, handler, options = {}) {
  const server = http.createServer((req, res) => {
    Promise.resolve().then(() => handler(req, res)).catch(error => {
      // Keep server-side assertion errors attached to the test, not as unhandled rejections.
      t.diagnostic(error.stack);
      res.destroy(error);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  return { server, url, client: new NativeClient({ url, token, accountId, ...options }) };
}
const collect = async iterable => { const items = []; for await (const item of iterable) items.push(item); return items; };

test('v3.2.1 media errors classify queue backoff, cancellation and nonretryable conflict without transport retries', async t => {
  let status, errorCode, requests = 0;
  const { client, url } = await fake(t, (_req, res) => {
    requests++; json(res, { error: { code: errorCode } }, status);
  });
  const manager = new ManagerNative({ url, token });
  for (const [httpStatus, nativeCode, retryable, cancelled] of [
    [503, 'media_queue_full', true, false], [410, 'media_cancelled', false, true],
    [410, 'voice_cancelled', false, true], [409, 'media_job_not_retryable', false, false],
    [409, 'idempotency_conflict', false, false], [410, 'event_cursor_expired', false, false],
  ]) {
    status = httpStatus; errorCode = nativeCode;
    const before = requests;
    await assert.rejects(client.account(), error => {
      assert.ok(error instanceof NativeError); assert.equal(error.code, nativeCode);
      assert.equal(error.retryable, retryable); assert.equal(error.retryWithBackoff, retryable);
      assert.equal(error.cancelled, cancelled); return true;
    });
    if (nativeCode !== 'event_cursor_expired') await assert.rejects(manager.account(accountId), error => {
      assert.ok(error instanceof ManagerNativeError); assert.equal(error.code, nativeCode);
      assert.equal(error.retryWithBackoff, retryable); assert.equal(error.cancelled, cancelled); return true;
    });
    assert.equal(requests - before, nativeCode === 'event_cursor_expired' ? 1 : 2);
  }
});

test('v3.2.1 send lookup accepts MediaJob thread identity and polls jobs without coercing native IDs', async t => {
  const jobId = '18446744073709551615';
  let job = { id: jobId, accountId, kind: 'send', threadId: 'peer', state: 'running', phase: 'uploading' };
  const { client } = await fake(t, (req, res) => {
    assert.ok(req.url === `${root}/jobs/${jobId}` || req.url === `${root}/sends/by-idempotency-key?key=job-key`);
    json(res, job);
  });
  assert.deepEqual(await client.sendByKey('job-key'), job);
  assert.equal((await client.sendJob(jobId)).id, jobId);
  job = { ...job, accountId: 'wrong-account' };
  await assert.rejects(client.sendByKey('job-key'), code('invalid_response'));
  job = { ...job, accountId, kind: 'download', destination: 'peer' };
  await assert.rejects(client.sendJob(jobId), code('invalid_response'));
});

test('unknown SSE kinds pass through future payload shapes without interrupting intake', async t => {
  const { client } = await fake(t, (_req, res) => {
    stream(res);
    res.end(frame(1, { kind: 'future.event', data: null }) + frame(2, { kind: 'future.event', data: ['fixture'] }) + frame(3));
  });
  const events = await collect(client.watch());
  assert.deepEqual(events.map(event => event.cursor), ['1', '2', '3']);
  assert.equal(events[0].data, null);
});

// URL and option failures happen locally, before any connection or mutation.
test('validates transport URL, token, identifiers and bounded options without leaking inputs', () => {
  const options = { url: 'http://localhost', token, accountId };
  for (const url of [
    'http://example.com', 'ftp://localhost', 'http://127.1', 'http://2130706433',
    'http://0177.0.0.1', 'http://127.0.0.2', 'http://localhost.',
    'http://user:password@localhost', 'http://@localhost', 'http://localhost/?',
    'http://localhost/#', 'http://localhost/?token=secret', 'http://localhost/#secret',
    'http://localhost/a/../b', 'http://localhost/%2e%2e/b', 'http://localhost/a%2fb',
    'http://localhost/\\b', ' http://localhost', 'http://localhost/%00', 'not-a-url',
  ]) {
    assert.throws(() => new NativeClient({ ...options, url }), code('invalid_input'));
  }
  for (const url of ['http://localhost/api', 'http://127.0.0.1:1234/api/', 'http://[::1]:1234', 'https://example.com/scope']) {
    assert.ok(new NativeClient({ ...options, url }));
  }
  for (const bad of ['', null, 'x\r\ny', 'x\ty', 'x\0y', 'x\x7fy', 'x\x85y']) {
    assert.throws(() => new NativeClient({ ...options, token: bad }), code('invalid_input'));
  }
  for (const bad of ['', '.', '..', 1, 'x\0y', 'x'.repeat(4097)]) {
    assert.throws(() => new NativeClient({ ...options, accountId: bad }), code('invalid_input'));
  }
  for (const name of ['timeoutMs', 'streamIdleMs', 'maxResponseBytes']) {
    for (const bad of [0, -1, NaN, Infinity, 1.5, '1']) {
      assert.throws(() => new NativeClient({ ...options, [name]: bad }), code('invalid_input'));
    }
  }
  assert.doesNotMatch(new NativeError('request_failed', 500).message, /private-test-token/);
});

test('account-scoped endpoints preserve a safe base path and opaque ID escaping', async t => {
  const requests = [];
  const scopedAccount = 'account/a?#%';
  const scopedRoot = `/proxy/native/v1/accounts/${encodeURIComponent(scopedAccount)}`;
  const { url } = await fake(t, async (req, res) => {
    requests.push(req.url);
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    const decoded = decodeURIComponent(req.url.split('/').at(-1));
    if (req.url === '/proxy/native/v1/status') return json(res, { state: 'running' });
    if (req.url === scopedRoot) return json(res, { id: scopedAccount });
    if (req.url.includes('/consumers/')) {
      assert.equal(req.method, 'POST');
      assert.deepEqual(await body(req), { cursor: '900719925474099312345' });
      res.writeHead(204); return res.end();
    }
    if (req.url.includes('/messages/')) return json(res, { ...message, id: decoded, accountId: scopedAccount });
    json(res, { id: decoded });
  });
  const client = new NativeClient({ url: `${url}/proxy/native`, token, accountId: scopedAccount });
  assert.equal((await client.status()).state, 'running');
  assert.equal((await client.account()).id, scopedAccount);
  assert.equal((await client.contact('peer/a?#%')).id, 'peer/a?#%');
  assert.equal((await client.group('room/a?#%')).id, 'room/a?#%');
  assert.equal((await client.message('message/a?#%')).id, 'message/a?#%');
  assert.equal(await client.ack('900719925474099312345'), undefined);
  assert.deepEqual(requests, [
    '/proxy/native/v1/status', scopedRoot,
    `${scopedRoot}/contacts/peer%2Fa%3F%23%25`, `${scopedRoot}/groups/room%2Fa%3F%23%25`,
    `${scopedRoot}/messages/message%2Fa%3F%23%25`, `${scopedRoot}/consumers/onebot-v11/ack`,
  ]);
});

test('list follows ALL opaque cursor pages, filtering tombstones for each resource', async t => {
  const requests = [];
  const { client } = await fake(t, (req, res) => {
    requests.push(req.url);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.endsWith('/contacts')) assert.equal(url.searchParams.get('relation'), 'all');
    if (!url.searchParams.has('cursor')) return json(res, { items: [{ id: '1' }, { id: 'gone', deleted: true, version: '2' }], nextCursor: 'opaque/a?&# +=' });
    assert.equal(url.searchParams.get('cursor'), 'opaque/a?&# +=');
    json(res, { items: [{ id: '2', displayName: '第二页' }], nextCursor: null });
  });
  for (const resource of ['contacts', 'groups', `groups/${encodeURIComponent('room/a?#%')}/members`]) {
    assert.deepEqual((await client.list(resource)).map(item => item.id), ['1', '2']);
    assert.ok(requests.at(-2).startsWith(`${root}/${resource}`));
  }
  assert.equal(requests.length, 6);
  await assert.rejects(client.list('../status'), code('invalid_input'));
  await assert.rejects(client.list('groups/%2e%2e/members'), code('invalid_input'));
});

test('list rejects repeated cursors, malformed items/pages and over 10000 items including tombstones', async t => {
  let page;
  const { client } = await fake(t, (_req, res) => json(res, page));
  page = { items: [], nextCursor: 'same' };
  await assert.rejects(client.list('contacts'), code('pagination_cursor_repeated'));
  for (const bad of [null, [], { items: null, nextCursor: null }, { items: [], nextCursor: 2 }, { items: [] },
    { items: [null], nextCursor: null }, { items: [[]], nextCursor: null },
    { items: [{ id: 42 }], nextCursor: null }, { items: [{ id: 'x', deleted: true }], nextCursor: null }]) {
    page = bad;
    await assert.rejects(client.list('contacts'), code('invalid_response'));
  }
  page = { items: Array.from({ length: 10001 }, (_, n) => ({ id: String(n), deleted: true, version: '1' })), nextCursor: null };
  await assert.rejects(client.list('contacts'), code('pagination_limit'));
  page = { items: Array.from({ length: 10000 }, (_, n) => ({ id: String(n) })), nextCursor: null };
  assert.equal((await client.list('contacts')).length, 10000);
});

test('message identity requires exact account/id, thread and string-or-null sender/server IDs', async t => {
  let response = message;
  const { client } = await fake(t, (_req, res) => json(res, response));
  assert.deepEqual(await client.message('message-1'), message);
  for (const field of ['senderId', 'serverId']) {
    response = { ...message, [field]: null };
    assert.equal((await client.message('message-1'))[field], null);
    for (const value of [1, {}, [], undefined]) {
      response = { ...message, [field]: value };
      await assert.rejects(client.message('message-1'), code('invalid_response'));
    }
  }
  for (const patch of [{ id: 'other' }, { id: 1 }, { accountId: 'other' }, { threadId: null }, { threadId: 1 }, { threadId: '' }]) {
    response = { ...message, ...patch };
    await assert.rejects(client.message('message-1'), code('invalid_response'));
  }
  response = { id: 'other' };
  await assert.rejects(client.account(), code('invalid_response'));
  await assert.rejects(client.contact('peer'), code('invalid_response'));
  await assert.rejects(client.group('room'), code('invalid_response'));
});

test('sendText preserves exact text/key, validates send identities, and sendByKey escapes query only', async t => {
  const text = '  原样\r\nline\n🦊  ';
  const key = 'key/a?b&c=1#%+ end';
  const requests = [];
  const { client } = await fake(t, async (req, res) => {
    requests.push(req.url);
    if (req.method === 'POST') {
      assert.equal(req.url, `${root}/sends`);
      assert.equal(req.headers['idempotency-key'], key);
      assert.equal(req.headers['content-type'], 'application/json');
      assert.deepEqual(await body(req), { threadId: 'peer', text });
    }
    if (req.url.includes('by-idempotency-key')) {
      const parsed = new URL(req.url, 'http://localhost');
      assert.equal(parsed.pathname, `${root}/sends/by-idempotency-key`);
      assert.equal(parsed.searchParams.get('key'), key);
      assert.equal(parsed.searchParams.size, 1);
    }
    json(res, sendIntent);
  });
  assert.deepEqual(await client.sendText('peer', text, key), sendIntent);
  assert.deepEqual(await client.send('send-1'), sendIntent);
  assert.deepEqual(await client.sendByKey(key), sendIntent);
  assert.equal(requests.length, 3);
});

test('send response validates account/id/state/destination including requested destination and send ID', async t => {
  let response;
  const { client } = await fake(t, (_req, res) => json(res, response));
  for (const patch of [{ accountId: 'other' }, { id: 1 }, { id: '' }, { state: null }, { state: '' }, { destination: 1 }, { destination: '' }]) {
    response = { ...sendIntent, ...patch };
    await assert.rejects(client.sendText('peer', 'text', 'key'), code('invalid_response'));
    await assert.rejects(client.send('send-1'), code('invalid_response'));
    await assert.rejects(client.sendByKey('key'), code('invalid_response'));
  }
  response = { ...sendIntent, destination: 'wrong' };
  await assert.rejects(client.sendText('peer', 'text', 'key'), code('invalid_response'));
  response = { ...sendIntent, id: 'wrong' };
  await assert.rejects(client.send('send-1'), code('invalid_response'));
});

test('input validation prevents malformed mutation requests and does not trim or silently replace keys', async t => {
  let calls = 0;
  const { client } = await fake(t, (_req, res) => { calls++; json(res, sendIntent); });
  for (const key of ['', 'x\ny', 'x\ty', ' x ', 'x'.repeat(201), null]) {
    await assert.rejects(client.sendText('peer', 'text', key), code('invalid_input'));
    await assert.rejects(client.sendByKey(key), code('invalid_input'));
  }
  for (const text of ['', null, 12, 'x\0y', '🦊'.repeat(16385)]) {
    await assert.rejects(client.sendText('peer', text, 'key'), code('invalid_input'));
  }
  for (const cursor of [1, '-1', '1e2', '', null]) await assert.rejects(client.ack(cursor), code('invalid_input'));
  assert.equal(calls, 0);
});

test('native errors retain safe codes/status but never upstream error text, URL or secrets', async t => {
  let payload = { error: { code: 'account_not_found', message: `${token} secret message body` } };
  const { client } = await fake(t, (_req, res) => json(res, payload, 404));
  await assert.rejects(client.status(), error => {
    code('account_not_found', 404)(error);
    assert.doesNotMatch(error.stack, /private-test-token|secret message body|127\.0\.0\.1/);
    return true;
  });
  for (const bad of [token, 'bad code\nsecret', 'x'.repeat(81)]) {
    payload = { error: { code: bad } };
    await assert.rejects(client.status(), code('request_failed', 404));
  }
});

test('never follows same-host or cross-host redirects and never retries a mutation', async t => {
  let leaked = 0;
  const target = await fake(t, (_req, res) => { leaked++; json(res, {}); });
  let calls = 0;
  let destination = `${target.url}/stolen-token`;
  let mode = 'redirect';
  const { client, url } = await fake(t, (_req, res) => {
    calls++;
    if (mode === 'disconnect') return res.destroy();
    if (mode === 'error') return json(res, { error: { code: 'temporary_failure' } }, 503);
    res.writeHead(307, { Location: destination }); res.end();
  });
  await assert.rejects(client.status(), code('redirect_forbidden', 307));
  assert.equal(calls, 1);
  assert.equal(leaked, 0);
  destination = `${url}/elsewhere`;
  await assert.rejects(client.sendText('peer', 'text', 'key'), code('redirect_forbidden', 307));
  assert.equal(calls, 2);
  mode = 'error';
  await assert.rejects(client.sendText('peer', 'text', 'key'), code('temporary_failure', 503));
  assert.equal(calls, 3);
  mode = 'disconnect';
  await assert.rejects(client.sendText('peer', 'text', 'key'), code('request_failed'));
  assert.equal(calls, 4);
  assert.equal(leaked, 0);
});

test('JSON request timeout covers response body after headers, including native error bodies', async t => {
  let status = 200;
  const { client } = await fake(t, (_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.write('{"secret":'); // Never complete the body.
  }, { timeoutMs: 60 });
  await assert.rejects(client.status(), code('timeout'));
  status = 500;
  await assert.rejects(client.status(), code('timeout'));
});

test('JSON response is bounded both by Content-Length and actual chunks; invalid JSON is sanitized', async t => {
  let mode = 'length';
  const { client } = await fake(t, (_req, res) => {
    if (mode === 'length') { res.writeHead(200, { 'Content-Length': 1000 }); return res.end('x'.repeat(1000)); }
    if (mode === 'chunks') { res.write('x'.repeat(90)); return res.end('x'.repeat(90)); }
    if (mode === 'invalid') return res.end(`secret ${token}`);
    return json(res, { error: { code: 'x'.repeat(1000) } }, 500);
  }, { maxResponseBytes: 128 });
  await assert.rejects(client.status(), code('response_too_large', 200));
  mode = 'chunks';
  await assert.rejects(client.status(), code('response_too_large', 200));
  mode = 'invalid';
  await assert.rejects(client.status(), code('invalid_response', 200));
  mode = 'error';
  await assert.rejects(client.status(), code('response_too_large', 500));
});

test('external cancellation works before HTTP request and during a JSON body read', async t => {
  let calls = 0;
  const ac = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const { client } = await fake(t, (_req, res) => {
    calls++; res.writeHead(200); res.write('{'); started();
  });
  ac.abort(new Error(`${token} must not escape`));
  await assert.rejects(client.status(ac.signal), code('aborted'));
  assert.equal(calls, 0);
  const controller = new AbortController();
  const request = client.status(controller.signal);
  await ready;
  controller.abort(new Error(token));
  await assert.rejects(request, error => {
    code('aborted')(error);
    assert.doesNotMatch(error.stack, /private-test-token/);
    return true;
  });
});

test('SSE handles byte-split UTF-8, CRLF and multiline JSON, duplicate and huge exact decimal cursors', async t => {
  const start = '900719925474099312345';
  const n = '900719925474099312346';
  const expected = { cursor: n, kind: 'message.committed', createdAt: '2026-01-02T03:04:05Z', data: { text: '🦊你好' } };
  const wire = `:keepalive\r\n\r\nevent: native\r\nid: ${n}\r\ndata: {"cursor":"${n}",\r\ndata: "kind":"message.committed","createdAt":"${expected.createdAt}","data":{"text":"🦊你好"}}\r\n\r\n${frame(n, expected)}`;
  const { client } = await fake(t, async (req, res) => {
    assert.equal(req.url, `${root}/events/stream?after=${start}`);
    assert.equal(req.headers.accept, 'text/event-stream');
    stream(res);
    for (const byte of Buffer.from(wire)) { res.write(Buffer.from([byte])); await nextTurn(); }
    res.end();
  });
  assert.deepEqual(await collect(client.watch(start)), [expected, expected]);
});

test('SSE allows LF, CR and no id, ignores fields/comments and discards incomplete final frame', async t => {
  const { client } = await fake(t, (_req, res) => {
    stream(res);
    res.end(`: comment\nretry: 123\n\n${frame(1)}data: {"cursor":"2","kind":"unknown.type","data":{}}\r\r${frame(3).trimEnd()}`);
  });
  assert.deepEqual((await collect(client.watch())).map(event => event.cursor), ['1', '2']);
});

test('SSE rejects cursor mismatch, backward cursor, malformed JSON/native event and invalid UTF-8', async t => {
  let wire;
  const { client } = await fake(t, (_req, res) => { stream(res); res.end(wire); });
  for (const invalidWire of [
    frame(1, { cursor: '2' }), frame(2) + frame(1), frame(0),
    'data: invalid JSON\n\n', 'data: null\n\n',
    frame(1, { data: null }), frame(1, { data: [] }), frame(1, { kind: 2 }),
    frame(1, { cursor: 1 }), frame(1, { cursor: '-1' }),
    Buffer.from([100, 97, 116, 97, 58, 32, 0xff, 10, 10]),
  ]) {
    wire = invalidWire;
    await assert.rejects(collect(client.watch('1')), error => {
      assert.ok(error instanceof NativeError);
      assert.ok(['invalid_response', 'request_failed'].includes(error.code));
      return true;
    });
  }
});

test('SSE explicit error frame preserves event_cursor_expired without yielding an event', async t => {
  let wire = 'event: error\r\ndata: {"error":{"code":"event_cursor_expired","message":"secret"}}\r\n\r\n';
  const { client } = await fake(t, (_req, res) => { stream(res); res.end(wire); });
  await assert.rejects(collect(client.watch('77')), code('event_cursor_expired', 410));
  wire = 'event: error\ndata: {"error":{"code":"stream_unavailable"}}\n\n';
  await assert.rejects(collect(client.watch()), code('stream_unavailable', 500));
});

test('SSE frame limit counts bytes, multiline accumulation and ignored comments, not total stream size', async t => {
  let wire;
  const { client } = await fake(t, (_req, res) => { stream(res); res.end(wire); });
  for (const oversized of [
    `data: ${'a'.repeat(1024 * 1024)}\n\n`,
    Array(1600).fill(`data: ${'x'.repeat(700)}\n`).join('') + '\n',
    `: ${'🦊'.repeat(270000)}\n\n`,
    Array(1600).fill(`: ${'x'.repeat(700)}\n`).join('') + '\n',
  ]) {
    wire = oversized;
    await assert.rejects(collect(client.watch()), code('sse_frame_too_large'));
  }
  wire = Array.from({ length: 3 }, (_, i) => frame(i + 1, { data: { text: 'a'.repeat(400000) } })).join('');
  assert.equal((await collect(client.watch())).length, 3);
});

test('SSE abort cancels a pending read and closes the reader connection; early return also closes it', async t => {
  let closed;
  let ready;
  let connectionClosed = new Promise(resolve => { closed = resolve; });
  let connectionReady = new Promise(resolve => { ready = resolve; });
  const { client } = await fake(t, (_req, res) => {
    res.on('close', () => closed());
    stream(res); res.write(frame(1)); ready();
  });
  const controller = new AbortController();
  const iterator = client.watch('0', controller.signal);
  assert.equal((await iterator.next()).value.cursor, '1');
  await connectionReady;
  const next = iterator.next();
  controller.abort(new Error(token));
  await assert.rejects(next, code('aborted'));
  await connectionClosed;
  connectionClosed = new Promise(resolve => { closed = resolve; });
  for await (const event of client.watch()) { assert.equal(event.cursor, '1'); break; }
  await connectionClosed;
});

test('SSE idle timeout and connection timeout are independently bounded', async t => {
  let mode = 'idle';
  const { client } = await fake(t, (_req, res) => {
    if (mode === 'idle') { stream(res); res.write(':connected\n\n'); }
    // In connection mode do not send even the headers.
  }, { timeoutMs: 100, streamIdleMs: 40 });
  await assert.rejects(collect(client.watch()), code('stream_idle_timeout'));
  mode = 'connection';
  await assert.rejects(collect(client.watch()), code('timeout'));
});

test('SSE rejects a non-stream content type and honors HTTP native errors without connecting again', async t => {
  let calls = 0;
  let mode = 'json';
  const { client } = await fake(t, (_req, res) => {
    calls++;
    if (mode === 'json') return json(res, {});
    json(res, { error: { code: 'event_cursor_expired' } }, 410);
  });
  await assert.rejects(collect(client.watch()), code('invalid_response'));
  mode = 'error';
  await assert.rejects(collect(client.watch()), code('event_cursor_expired', 410));
  assert.equal(calls, 2);
});
