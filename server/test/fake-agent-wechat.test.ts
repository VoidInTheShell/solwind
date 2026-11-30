import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './support/wait-for.ts';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeAgentWechat, loadScenario, replayScenario } from './support/fake-agent-wechat/index.ts';
import type { FakeAgentWechat, FakeOptions } from './support/fake-agent-wechat/index.ts';
import { openapi, validate } from './support/fake-agent-wechat/schema.ts';
import { fixtureAccountId, fixtureSelfId, fixturePeerId, fixtureGroupId } from './support/fake-agent-wechat/fixtures.ts';

const root = `/v1/accounts/${fixtureAccountId}`;
const scenarioUrl = (name: string) => new URL(`./support/fake-agent-wechat/scenarios/${name}.json`, import.meta.url);
async function setup(t: TestContext, options: FakeOptions = {}) {
  const fake = await createFakeAgentWechat(options);
  t.after(() => fake.close());
  return fake;
}
function operationFor(method: string, path: string) {
  const pathname = path.split('?')[0];
  const match = Object.entries(openapi.paths).find(([pattern, methods]: any) => methods[method.toLowerCase()] && new RegExp(`^${pattern.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(pathname));
  assert.ok(match, `Route absent from upstream schema: ${method} ${pathname}`);
  return (match[1] as any)[method.toLowerCase()];
}
function assertSchema(value: any, name: string) { assert.deepEqual(validate(value, openapi.components.schemas[name]), [], name); }
function assertResponse(method: string, path: string, status: number, value: any) {
  const op = operationFor(method, path);
  if (status >= 400) { assertSchema(value, 'ApiError'); return; }
  const response = op.responses[String(status)]; assert.ok(response, `${method} ${path}: unexpected status ${status}`);
  const schema = response.content?.['application/json']?.schema;
  if (schema && Object.keys(schema).length) assert.deepEqual(validate(value, schema), [], `${method} ${path}`);
  else if (/\/(events|event-log|messages\/[^/]+\/media)(\?|$)/.test(path)) {
    const itemSchema = /\/media(?:\?|$)/.test(path) ? 'MediaAsset' : 'NativeEvent';
    assert.deepEqual(validate(value, { type: 'object', required: itemSchema === 'NativeEvent' ? ['items', 'nextCursor'] : ['items'], properties: { items: { type: 'array', items: { $ref: `#/components/schemas/${itemSchema}` } }, nextCursor: { type: 'string' } } }), []);
  }
  else if (op['x-agent-wechat-sdk-response']?.length) assert.deepEqual(validate(value, { anyOf: op['x-agent-wechat-sdk-response'] }), [], `${method} ${path}: SDK schema`);
  if (path.split('?')[0].endsWith('/media') && value.items) value.items.forEach((v: any) => assertSchema(v, 'MediaAsset'));
  if (/\/media\/[^/]+$/.test(path.split('?')[0])) assertSchema(value, 'MediaAsset');
  if (/\/(events|event-log)(\?|$)/.test(path)) { assert.equal(typeof value.nextCursor, 'string'); value.items.forEach((v: any) => assertSchema(v, 'NativeEvent')); }
  if (/\/ack$/.test(path)) { assert.equal(typeof value.cursor, 'string'); assert.equal(value.messageReadStateChanged, false); }
  if (/\/accounts(?:\/fixture-account)?$/.test(path)) {
    for (const account of value.items ?? [value]) { assert.equal(account.id, fixtureAccountId); assert.equal(typeof account.authenticated, 'boolean'); assert.equal(typeof account.connection, 'string'); }
  }
  if (path.endsWith('/capabilities')) { assert.equal(value.textMentions, true); assert.deepEqual(value.mediaKinds, ['image', 'file', 'video', 'voice']); }
}
async function call(fake: FakeAgentWechat, method: string, path: string, body?: any, options: { key?: string; token?: string; status?: number; headers?: Record<string, string>; raw?: boolean } = {}) {
  const headers = { authorization: `Bearer ${options.token ?? fake.token}`, ...options.headers };
  if (options.key) headers['idempotency-key'] = options.key;
  if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json';
  const response = await fetch(fake.url + path, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  if (options.status !== undefined) assert.equal(response.status, options.status, `${method} ${path}`);
  if (options.raw) return response;
  const value = await response.json(); assertResponse(method, path, response.status, value); return value;
}
async function sse(fake: FakeAgentWechat, path: string, extra: Record<string, string> = {}) {
  const controller = new AbortController();
  const response = await fetch(fake.url + path, { headers: { authorization: `Bearer ${fake.token}`, ...extra }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type')!, /text\/event-stream/);
  const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = '';
  return {
    async next(): Promise<any> {
      while (true) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (!data) continue;
          const value = JSON.parse(data);
          if (frame.includes('event: error')) { assertSchema(value, 'ApiError'); return value; }
          assertSchema(value, 'NativeEvent'); assert.equal(/^id: (.*)$/m.exec(frame)?.[1], value.cursor); return value;
        }
        const { done, value } = await reader.read(); if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
    close: async () => { await reader.cancel(); controller.abort(); },
  };
}

test('every implemented route returns a vendored OpenAPI/SDK schema response', async t => {
  const fake = await setup(t);
  const basic = await loadScenario(scenarioUrl('basic-private-and-group')); fake.control.seed(basic.seed!);
  fake.control.seed({ messages: [{ id: 'fixture-own', senderId: fixtureSelfId, direction: 'outgoing' }] });
  const visited = new Set<string>();
  const visit = async (method: string, path: string, body?: any, options: any = {}) => {
    const route = fake.routes.find(r => r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(path.split('?')[0]));
    assert.ok(route); visited.add(`${method} ${route.path}`);
    return call(fake, method, path, body, options);
  };
  for (const path of ['/v1/status', '/v1/accounts', root, root + '/capabilities']) await t.test(`GET ${path}`, () => visit('GET', path));
  await visit('POST', '/v1/accounts', { id: fake.accountId }, { status: 409 });
  const login = await visit('POST', root + '/login-attempts', {}, { key: 'fixture-login', status: 202 });
  for (const path of ['/login-attempts', '/operations']) {
    await visit('GET', `${root}${path}/${login.id}`);
    const qr = await visit('GET', `${root}${path}/${login.id}/qr`, undefined, { raw: true, status: 200 });
    assert.equal(qr.headers.get('content-type'), 'image/png'); assert.equal(Buffer.from(await qr.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
  }
  await visit('POST', `${root}/login-attempts/${login.id}/cancel`);
  for (const path of ['/login-attempts', '/operations']) await visit('DELETE', `${root}${path}/${login.id}`);
  for (const path of ['/connect', '/logout']) await visit('POST', root + path, {}, { key: `fixture${path}`, status: 202 });
  await visit('POST', root + '/disconnect', {});
  fake.control.emit('fixture.event', { future: true });
  for (const path of ['/events', '/event-log']) await visit('GET', root + path);
  const stream = await sse(fake, root + '/events/stream'); assert.equal((await stream.next()).kind, 'operation.updated'); await stream.close(); visited.add('GET /v1/accounts/{a}/events/stream');
  await visit('POST', root + '/consumers/fixture-consumer/ack', { cursor: '1' });
  for (const [path, id] of [['contacts', fixturePeerId], ['groups', fixtureGroupId], ['messages', 'fixture-own'], ['threads', fixturePeerId], ['contact-requests', 'fixture-request']]) {
    await visit('GET', `${root}/${path}`); await visit('GET', `${root}/${path}/${id}`);
  }
  await visit('GET', `${root}/threads/${fixturePeerId}/messages`);
  fake.control.seed({ avatars: { [fixturePeerId]: 'cached' } });
  const avatar = await visit('GET', `${root}/avatars/${fixturePeerId}`, undefined, { raw: true, status: 200 }); assert.equal(avatar.headers.get('content-type'), 'image/png');
  const refresh = await visit('POST', `${root}/avatars/${fixturePeerId}/refresh`, { roomId: fixtureGroupId }, { status: 202 }); assertSchema(refresh, 'NativeOperation');
  await visit('GET', `${root}/groups/${fixtureGroupId}/members`);
  await visit('GET', `${root}/groups/${fixtureGroupId}/members/${fixturePeerId}`);
  const accept = await visit('POST', root + '/contact-requests/fixture-request/accept', { expectedVersion: 'fixture-request-1' }, { key: 'fixture-accept', status: 202 }); fake.control.driveOperation(accept.id, 'succeeded');
  for (const [method, path, body] of [
    ['POST', '/groups', { members: [fixturePeerId, fixtureSelfId], name: 'Fixture created' }],
    ['PATCH', `/groups/${fixtureGroupId}`, { name: 'Fixture renamed' }],
    ['PUT', `/groups/${fixtureGroupId}/my-name`, { displayName: '' }],
    ['DELETE', `/groups/${fixtureGroupId}/announcement`, {}],
    ['POST', `/groups/${fixtureGroupId}/members`, { members: ['wxid_fixture_added'] }],
    ['DELETE', `/groups/${fixtureGroupId}/members`, { members: ['wxid_fixture_added'] }],
    ['POST', `/groups/${fixtureGroupId}/leave`, {}],
  ] as const) {
    const op = await visit(method, root + path, body, { key: `fixture-${method}-${path}`, status: 202 });
    assert.equal(op.state, 'queued'); fake.control.driveOperation(op.id, 'succeeded');
  }
  await visit('GET', root + '/group-mutations/by-idempotency-key?key=' + encodeURIComponent(`fixture-PATCH-/groups/${fixtureGroupId}`));
  const recall = await visit('POST', root + '/messages/fixture-own/recall', { serverId: '18446744073709551001' }, { key: 'fixture-recall', status: 202 }); fake.control.driveOperation(recall.id, 'succeeded');
  const send = await visit('POST', root + '/sends', { threadId: fixturePeerId, text: 'Fixture send' }, { key: 'fixture-send', status: 202 });
  await visit('GET', `${root}/sends/${send.id}`); await visit('GET', root + '/sends/by-idempotency-key?key=fixture-send'); await visit('POST', `${root}/sends/${send.id}/cancel`);
  const form = new FormData(); const content = Buffer.from([0, 255, 13, 10, 42]); form.set('file', new Blob([content], { type: 'application/octet-stream' }), 'fixture.bin');
  const source = await visit('POST', root + '/uploads', form, { status: 201 }); assert.equal(source.byteLength, 5); assertSchema(source, 'OwnedMediaSource');
  const job = await visit('POST', root + '/sends', { threadId: fixturePeerId, kind: 'file', sourceId: source.id }, { key: 'fixture-media', status: 202 }); assertSchema(job, 'MediaJob');
  await visit('GET', `${root}/jobs/${job.id}`); await visit('POST', `${root}/jobs/${job.id}/cancel`);
  fake.control.driveJob(job.id, 'failed', { retryable: true }); await visit('POST', `${root}/jobs/${job.id}/retry`, {}, { status: 202 });
  fake.control.seed({ messages: [{ id: 'fixture-media-message', type: 34 }], media: [{ id: 'fixture-asset', messageId: 'fixture-media-message', kind: 'voice', variant: 'normal' }] });
  await visit('GET', root + '/messages/fixture-media-message/media'); await visit('GET', root + '/media/fixture-asset');
  const transfer = await visit('POST', root + '/messages/fixture-media-message/media-transfers', { messageId: 'fixture-media-message' }, { status: 202 }); fake.control.driveJob(transfer.id, 'available');
  const audio = await visit('GET', root + '/media/fixture-asset/content', undefined, { raw: true, status: 200 }); assert.equal(audio.headers.get('content-type'), 'audio/wav'); assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
  assert.deepEqual(fake.routes.map(r => `${r.method} ${r.path}`).filter(r => !visited.has(r)), [], 'every implemented method/path must be exercised');
  assert.equal(visited.size, 57);
});

test('SSE resume, newest, explicit-after/header precedence, JSON pages and ACK', async t => {
  const f = await setup(t);
  const e1 = f.control.emit('fixture.first'), e2 = f.control.emit('fixture.second');
  let stream = await sse(f, root + '/events/stream?after=' + e1.cursor); assert.deepEqual(await stream.next(), e2); await stream.close();
  stream = await sse(f, root + '/events/stream?newest=true', { 'Last-Event-ID': e1.cursor }); assert.deepEqual(await stream.next(), e2); await stream.close();
  stream = await sse(f, root + '/events/stream?after=0', { 'Last-Event-ID': e2.cursor }); assert.deepEqual(await stream.next(), e1); await stream.close();
  stream = await sse(f, root + '/events/stream?newest=true'); const e3 = f.control.emit('fixture.third'); assert.deepEqual(await stream.next(), e3); await stream.close();
  stream = await sse(f, root + '/events', { Accept: 'application/json, text/event-stream; charset=utf-8' }); assert.deepEqual(await stream.next(), e1); await stream.close();
  const page = await call(f, 'GET', root + '/events?newest=true&limit=2'); assert.deepEqual(page.items, [e2, e3]); assert.equal(page.nextCursor, e3.cursor);
  await call(f, 'POST', root + '/consumers/fixture/ack', { cursor: e3.cursor }); assert.equal(f.control.snapshot().acks.fixture, e3.cursor);
  const invalid = await call(f, 'GET', root + '/events?after=0&newest=true', undefined, { status: 400 }); assert.equal(invalid.error.code, 'invalid_request');
  for (const after of ['-1', 'abc', '9223372036854775808']) assert.equal((await call(f, 'GET', root + '/events?after=' + after, undefined, { status: 400 })).error.code, 'invalid_cursor');
});

test('bounded log expires exactly before oldest retained minus one; active expiry is an SSE error', async t => {
  const f = await setup(t, { eventLogLimit: 2 });
  f.control.emit('fixture.one'); f.control.emit('fixture.two'); f.control.emit('fixture.three');
  for (const path of ['/events?after=0', '/events/stream?after=0']) assert.equal((await call(f, 'GET', root + path, undefined, { status: 410 })).error.code, 'event_cursor_expired');
  assert.equal((await call(f, 'GET', root + '/events?after=1')).items.length, 2);
  const stream = await sse(f, root + '/events/stream?newest=true'); f.control.emit('fixture.four'); f.control.expireCursor();
  assert.equal((await stream.next()).kind, 'fixture.four'); assert.equal((await stream.next()).error.code, 'event_cursor_expired'); assert.equal(await stream.next(), null); await stream.close();
  assert.equal((await call(f, 'GET', root + '/events?after=3', undefined, { status: 410 })).error.code, 'event_cursor_expired');
  const recent = await call(f, 'GET', root + '/events?newest=true'); assert.deepEqual(recent.items, []);
});

test('idempotency preserves sends, jobs and login attempts; conflicting bodies never resubmit', async t => {
  const f = await setup(t);
  const body = { threadId: fixtureGroupId, text: '@Fixture peer\u2005fixture', mentions: { userIds: [fixturePeerId], positions: [{ index: 0, start: 0, end: 14 }] }, quote: { messageId: 'fixture-parent', serverId: '18446744073709551001' } };
  const a = await call(f, 'POST', root + '/sends', body, { key: 'fixture-key', status: 202 });
  const b = await call(f, 'POST', root + '/sends', { quote: body.quote, mentions: body.mentions, text: body.text, threadId: body.threadId }, { key: 'fixture-key', status: 202 }); assert.equal(a.id, b.id);
  assert.equal((await call(f, 'POST', root + '/sends', { ...body, text: 'Fixture different' }, { key: 'fixture-key', status: 409 })).error.code, 'idempotency_conflict');
  assert.equal((await call(f, 'POST', root + '/sends', { threadId: fixturePeerId, text: 'Fixture' }, { status: 400 })).error.code, 'idempotency_key_required');
  f.control.driveSend(a.id, 'submitting'); f.control.driveSend(a.id, 'needs_review', { errorCode: 'send_outcome_unknown' });
  assert.equal((await call(f, 'GET', root + '/sends/by-idempotency-key?key=fixture-key')).state, 'needs_review'); assert.equal(f.control.snapshot().sends.length, 1);
  const login = await call(f, 'POST', root + '/login-attempts', { strategy: 'qr' }, { key: 'fixture-login', status: 202 });
  assert.equal((await call(f, 'POST', root + '/login-attempts', { strategy: 'qr' }, { key: 'fixture-login', status: 202 })).id, login.id);
  assert.equal((await call(f, 'POST', root + '/login-attempts', { strategy: 'auto' }, { key: 'fixture-login', status: 409 })).error.code, 'idempotency_conflict');
  const share = await call(f, 'POST', root + '/sends', { kind: 'share', threadId: fixturePeerId, title: 'Fixture', url: 'https://example.invalid/fixture' }, { key: 'fixture-share', status: 202 });
  assertSchema(share, 'NativeSendIntent'); f.control.driveSend(share.id, 'accepted', { serverId: '18446744073709551002' }); assert.equal((await call(f, 'GET', `${root}/sends/${share.id}`)).serverId, '18446744073709551002');
});

test('login QR flow, expiry, cancellation and connection changes', async t => {
  const f = await setup(t, { loginExpiryMs: 1000 });
  const login = await call(f, 'POST', root + '/login-attempts', {}, { status: 202 }); assert.equal(login.state, 'awaiting_scan');
  f.control.driveOperation(login.id, 'awaiting_approval'); f.control.driveOperation(login.id, 'succeeded');
  assert.equal((await call(f, 'GET', root)).connection, 'online');
  f.control.setConnection('reconnecting'); assert.equal((await call(f, 'GET', root)).connection, 'reconnecting');
  const expired = await call(f, 'POST', root + '/login-attempts', {}, { status: 202 });
  await waitFor(async () => (await call(f, 'GET', `${root}/login-attempts/${expired.id}`)).result?.code === 'operation_expired', 'login expiry');
  assert.equal((await call(f, 'GET', `${root}/login-attempts/${expired.id}`)).result.code, 'operation_expired');
  assert.equal((await call(f, 'GET', `${root}/login-attempts/${expired.id}/qr`, undefined, { status: 410 })).error.code, 'operation_expired');
});

test('scope and account grants, quote read scope, unknown routes and secret-free request headers', async t => {
  const f = await setup(t, { token: 'fixture-all', tokens: { 'fixture-all': ['read', 'send', 'media', 'admin', 'login'], 'fixture-read': ['read'], 'fixture-send': ['send'], 'fixture-media': ['media'], 'fixture-admin': ['admin'], 'fixture-wrong-account': { scopes: ['read'], accounts: ['fixture-other'] } } });
  for (const token of ['fixture-missing', '']) assert.equal((await call(f, 'GET', root, undefined, { token, status: 401 })).error.code, 'unauthorized');
  assert.equal((await call(f, 'GET', root, undefined, { token: 'fixture-wrong-account', status: 403 })).error.code, 'forbidden');
  for (const [method, path, body, token] of [
    ['POST', '/sends', { threadId: fixturePeerId, text: 'Fixture' }, 'fixture-read'],
    ['GET', '/messages/fixture/media', undefined, 'fixture-send'],
    ['POST', '/groups', {}, 'fixture-read'], ['POST', '/login-attempts', {}, 'fixture-admin'],
    ['POST', '/sends', { threadId: fixturePeerId, text: 'Fixture', quote: { messageId: 'fixture-parent', serverId: '18446744073709551001' } }, 'fixture-send'],
  ] as const) assert.equal((await call(f, method, root + path, body, { token, key: 'fixture-key', status: 403 })).error.code, 'forbidden');
  const response = await fetch(f.url + root + '/unknown?token=fixture-secret', { headers: { authorization: `Bearer ${f.token}`, cookie: 'fixture-secret', 'x-api-key': 'fixture-secret', 'x-fixture': 'kept' } });
  assert.equal(response.status, 404); assertSchema(await response.json(), 'ApiError');
  const record = f.requests.at(-1)!; assert.equal(record.unknownRoute, true); assert.equal(record.headers['x-fixture'], 'kept'); assert.equal(record.headers.authorization, undefined); assert.equal(record.headers.cookie, undefined); assert.equal(record.headers['x-api-key'], undefined); assert.equal(record.query.token, undefined);
});

test('messages keep opaque IDs, delayed voice commits update in order, own-only recalls', async t => {
  const f = await setup(t);
  await call(f, 'GET', root + '/messages/fixture-late', undefined, { status: 404 });
  f.control.delayMessage({ id: 'fixture-late', type: 34, body: null }, { commitMs: 10, updateMs: 25, patch: { body: 'Fixture transcription' } });
  assert.ok(!f.control.snapshot().messages.some(message => message.id === 'fixture-late'), 'commit is deferred');
  await waitFor(() => f.control.snapshot().events.some(event => event.kind === 'message.updated'), 'delayed voice update');
  const m = await call(f, 'GET', root + '/messages/fixture-late'); assert.equal(m.body, 'Fixture transcription'); assert.equal(m.serverId, '18446744073709551001');
  assert.deepEqual(f.control.snapshot().events.map(e => e.kind), ['message.committed', 'message.updated']);
  assert.equal((await call(f, 'POST', root + '/messages/fixture-late/recall', { serverId: m.serverId }, { key: 'fixture-not-own', status: 409 })).error.code, 'recall_target_unavailable');
  f.control.seed({ messages: [{ id: 'fixture-own', senderId: fixtureSelfId, direction: 'outgoing' }] });
  assert.equal((await call(f, 'POST', root + '/messages/fixture-own/recall', { serverId: '42' }, { key: 'fixture-wrong', status: 409 })).error.code, 'recall_target_changed');
  const op = await call(f, 'POST', root + '/messages/fixture-own/recall', { serverId: m.serverId }, { key: 'fixture-own', status: 202 }); f.control.driveOperation(op.id, 'succeeded');
  assert.equal((await call(f, 'GET', root + '/messages/fixture-own')).body, '[Message recalled]'); assert.ok(f.control.snapshot().events.some(e => e.kind === 'message.recalled'));
});

test('media kinds, multipart binary bytes, media job idempotency and WAV/encoded downloads', async t => {
  const f = await setup(t); const replay = replayScenario(f, await loadScenario(scenarioUrl('media-and-voice'))); await replay.done;
  const form = new FormData(); form.set('file', new Blob([Buffer.from('Fixture upload')]), 'fixture.txt');
  const source = await call(f, 'POST', root + '/uploads', form, { status: 201 });
  for (const kind of ['image', 'file', 'video', 'voice']) {
    const body = { kind, threadId: fixturePeerId, sourceId: source.id };
    const job = await call(f, 'POST', root + '/sends', body, { key: `fixture-${kind}`, status: 202 });
    assert.equal((await call(f, 'POST', root + '/sends', body, { key: `fixture-${kind}`, status: 202 })).id, job.id);
    f.control.driveSend(job.id, 'submitting'); f.control.driveSend(job.id, 'accepted', { serverMessageId: '18446744073709551003' });
    const terminalEvent = f.control.snapshot().events.find(e => e.kind === 'send.updated' && e.data.id === job.id); assert.equal(terminalEvent?.data.state, 'accepted');
  }
  for (const [assetId, quality, header] of [['fixture-voice-wav', 'normal', 'RIFF'], ['fixture-voice-encoded', 'encoded', 'FIXT']]) {
    const job = await call(f, 'POST', root + '/messages/fixture-voice/media-transfers', { messageId: 'fixture-voice', quality }, { status: 202 }); f.control.driveJob(job.id, 'available');
    const response = await call(f, 'GET', `${root}/media/${assetId}/content`, undefined, { raw: true, status: 200 });
    const bytes = Buffer.from(await response.arrayBuffer()); assert.equal(bytes.subarray(0, 4).toString(), header); assert.equal(bytes.includes(Buffer.from('#!SILK')), false);
  }
  assert.equal(f.control.snapshot().events.filter(e => e.kind === 'media.ready').length, 2);
  const pending = await call(f, 'GET', root + '/media/fixture-image-asset/content', undefined, { status: 409 }); assert.equal(pending.error.code, 'media_not_available');
  f.control.seedMedia({ id: 'fixture-expired', messageId: 'fixture-image', kind: 'image', state: 'expired' });
  assert.equal((await call(f, 'GET', root + '/media/fixture-expired/content', undefined, { status: 410 })).error.code, 'media_expired');
  const invalidForm = new FormData(); invalidForm.set('other', 'fixture'); assert.equal((await call(f, 'POST', root + '/uploads', invalidForm, { status: 400 })).error.code, 'invalid_upload');
  const missing = await call(f, 'POST', root + '/uploads', {}, { status: 400 }); assert.equal(missing.error.code, 'invalid_upload');
});

test('all three JSON scenarios replay; JSONL seed/actions/canned responses work', async t => {
  for (const name of ['basic-private-and-group', 'media-and-voice', 'faults']) await t.test(name, async t => {
    const f = await setup(t); const scenario = await loadScenario(scenarioUrl(name)); await replayScenario(f, scenario).done;
    const snapshot = f.control.snapshot();
    if (name === 'basic-private-and-group') { assert.ok(snapshot.messages.find(m => m.quote)); assert.ok(snapshot.messages.find(m => m.mentions.self)); assert.equal(snapshot.contacts.length, 4); }
    if (name === 'media-and-voice') { assert.equal(snapshot.messages.length, 4); assert.equal(snapshot.events.at(-1)?.kind, 'message.updated'); }
    if (name === 'faults') assert.equal((await call(f, 'GET', root + '/events?after=0', undefined, { status: 410 })).error.code, 'event_cursor_expired');
  });
  const dir = await mkdtemp(join(tmpdir(), 'solwind-fake-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'scenario.jsonl'); await writeFile(path, [
    { name: 'fixture-jsonl', seed: { contacts: [{ id: fixturePeerId }] }, faults: [{ method: 'GET', path: '/contacts', status: 200, body: { items: [], nextCursor: null, sourceGeneration: 'fixture', asOfEventCursor: '0', coverage: {} } }] },
    { atMs: 1, action: 'emit', kind: 'fixture.jsonl', data: { fixture: true } },
  ].map(v => JSON.stringify(v)).join('\n'));
  const f = await setup(t); await replayScenario(f, await loadScenario(path)).done; assert.equal((await call(f, 'GET', root + '/contacts')).items.length, 0); assert.equal((await call(f, 'GET', root + '/contacts')).items.length, 1);
  assert.equal(f.control.snapshot().events[0].kind, 'fixture.jsonl');
});

test('fault scenario serves 503/410/409, unknown send outcome and stream disconnect', async t => {
  const f = await setup(t); const replay = replayScenario(f, await loadScenario(scenarioUrl('faults')));
  const stream = await sse(f, root + '/events/stream?newest=true');
  const failed = await call(f, 'POST', root + '/messages/fixture-fault-message/media-transfers', { messageId: 'fixture-fault-message' }, { status: 503 }); assert.equal(failed.error.code, 'media_queue_full');
  for (const [status, code] of [[410, 'media_cancelled'], [409, 'media_not_available']] as const) assert.equal((await call(f, 'GET', root + '/media/fixture-fault-asset/content', undefined, { status })).error.code, code);
  const send = await call(f, 'POST', root + '/sends', { threadId: fixturePeerId, text: 'Fixture uncertain' }, { key: 'fixture-needs-review', status: 202 });
  await replay.done; assert.equal((await call(f, 'GET', `${root}/sends/${send.id}`)).state, 'needs_review');
  let event: any; do { event = await stream.next(); } while (event); await stream.close();
  assert.equal(f.control.snapshot().streamCount, 0);
  const reconnect = await sse(f, root + '/events/stream?newest=true');
  f.control.disconnectSse(); assert.equal(await reconnect.next(), null); await reconnect.close();
});

test('catalog pages, classification, member fallback and management effects remain observable', async t => {
  const f = await setup(t); const scenario = await loadScenario(scenarioUrl('basic-private-and-group')); f.control.seed(scenario.seed!);
  const page1 = await call(f, 'GET', root + '/contacts?limit=2'); assert.equal(page1.items.length, 2); assert.equal(page1.nextCursor, '2');
  const page2 = await call(f, 'GET', root + '/contacts?limit=2&cursor=' + page1.nextCursor); assert.equal(page2.items.length, 2); assert.equal(page2.nextCursor, null);
  assert.equal(page2.items[1].classification.category, 'business'); assert.equal(page2.items[1].relation, 'non_contact');
  const m = await call(f, 'GET', `${root}/groups/${fixtureGroupId}/members/${fixturePeerId}`); assert.equal(m.member.roomDisplayName, ''); assert.equal(m.member.mentionName, 'Fixture peer');
  const absent = await call(f, 'GET', `${root}/groups/${fixtureGroupId}/members/wxid_fixture_absent`); assert.equal(absent.state, 'unconfirmed'); assert.equal(absent.member, null);
  const op = await call(f, 'PATCH', `${root}/groups/${fixtureGroupId}`, { name: 'Fixture renamed' }, { key: 'fixture-rename', status: 202 });
  assert.equal((await call(f, 'GET', `${root}/groups/${fixtureGroupId}`)).name, 'Fixture group');
  assert.equal((await call(f, 'PATCH', `${root}/groups/${fixtureGroupId}`, { name: 'Fixture renamed' }, { key: 'fixture-rename', status: 202 })).id, op.id);
  f.control.driveOperation(op.id, 'succeeded');
  assert.equal((await call(f, 'GET', `${root}/groups/${fixtureGroupId}`)).name, 'Fixture renamed');
  assert.equal((await call(f, 'POST', root + '/contact-requests/fixture-request/accept', { expectedVersion: 'fixture-stale' }, { key: 'fixture-stale', status: 412 })).error.code, 'stale_contact_request');
  const accept = await call(f, 'POST', root + '/contact-requests/fixture-request/accept', { expectedVersion: 'fixture-request-1' }, { key: 'fixture-accept', status: 202 });
  f.control.driveOperation(accept.id, 'succeeded'); assert.equal((await call(f, 'GET', root + '/contacts/wxid_fixture_new')).relation, 'friend'); assert.equal((await call(f, 'GET', root + '/contact-requests')).pendingIncomingCount, 0);
});

test('latency, canned 5xx, close cancellation and schema validator rejects malformed data', async t => {
  const f = await setup(t);
  f.control.fault({ method: 'GET', path: '/capabilities', latencyMs: 30, status: 503, code: 'fixture_unavailable' });
  const start = performance.now(); assert.equal((await call(f, 'GET', root + '/capabilities', undefined, { status: 503 })).error.code, 'fixture_unavailable'); assert.ok(performance.now() - start >= 25);
  const long = replayScenario(f, { timeline: [{ atMs: 60_000, action: 'emit', kind: 'fixture.cancelled' }] }); long.cancel(); await long.done;
  assert.ok(validate({ serverId: 18446744073709551000 }, openapi.components.schemas.NativeMessage).length > 0);
  assert.ok(validate({ threadId: fixturePeerId, text: 'Fixture', unknown: 1 }, openapi.components.schemas.NativeTextSendRequest).length > 0);
  assert.ok(validate(2, { oneOf: [{ const: 1 }, { const: 3 }] }).length > 0);
  assert.deepEqual(validate({ fixture: [1, 2] }, { type: 'object', properties: { fixture: { type: 'array', items: { type: 'integer', minimum: 0 } } } }), []);
});

test('closing cancels delayed mutations, running scenarios and pending fault latency', async () => {
  const f = await createFakeAgentWechat();
  const replay = replayScenario(f, { timeline: [{ atMs: 60_000, action: 'emit', kind: 'fixture.never' }] });
  f.control.delayMessage({ id: 'fixture-never' }, { commitMs: 60_000 });
  f.control.fault({ method: 'GET', path: '/contacts', latencyMs: 60_000 });
  const request = fetch(f.url + root + '/contacts', { headers: { authorization: `Bearer ${f.token}` } }).catch(() => null);
  while (!f.requests.length) await delay(1);
  await f.close(); await replay.done; await request;
  assert.equal(f.control.snapshot().messages.length, 0); assert.equal(f.control.snapshot().events.length, 0);
});
