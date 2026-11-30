import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startSolwind } from '../src/runtime/solwind.ts';
import { EndpointObserver, sanitize, oneBotLabel, DebugSendTracker } from '../src/panel/runtime-observer.ts';
import type { EndpointConfig } from '../src/contract/config.ts';
import type { EndpointLogRow } from '../src/contract/store.ts';
import type { SendStatusResult } from '../src/contract/onebot.ts';
import type { ActivityRow, Endpoint, InvokeResult, LogLine, Page } from '../src/contract/panel-api.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureGroupId, fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown, name: string) {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out: ' + name);
}
async function sse(base: string, path: string, cookie: string) {
  const abort = new AbortController();
  const response = await fetch(base + path, { headers: { Cookie: cookie }, signal: abort.signal });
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
  return { frames, close: () => abort.abort() };
}

async function composed(t: test.TestContext, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-f3-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0,
      'messageLog.enabled': true, 'messageLog.includeBody': false, 'messageLog.persist': true,
      'reliability.initialCursor': 'zero', 'upstream.statusIntervalMs': 60000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20', ...extra } });
  const closers: (() => void)[] = [];
  t.after(async () => { for (const c of closers) c(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await runtime.config.createEndpoint({ 'endpoints[].id': 'fixture_ws', 'endpoints[].name': 'Fixture Bot', 'endpoints[].type': 'wsServer',
    'endpoints[].enabled': true, 'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0, 'endpoints[].heartbeatIntervalMs': 0 });
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const csrf = (await (await fetch(base + '/api/session', { headers: { Cookie: cookie } })).json()).csrfToken as string;
  fake.control.seed({ contacts: [{ id: fixturePeerId }], groups: [{ id: fixtureGroupId }] });
  const get = async <T>(path: string) => (await (await fetch(base + path, { headers: { Cookie: cookie } })).json()) as T;
  const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(body) });
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${(runtime.endpointAddress('fixture_ws') as { port: number }).port}/`);
    closers.push(() => ws.terminate()); await once(ws, 'open'); return ws;
  };
  return { runtime, fake, base, cookie, get, post, connect, closers };
}

test('debug send without a key gets debug-<uuid>, returns stages, then send-status follows upstream', async t => {
  const c = await composed(t, { 'upstream.sendTimeoutMs': 100 });
  const state = await sse(c.base, '/api/state/stream', c.cookie); c.closers.push(state.close);
  const userId = c.runtime.store.peer('user', fixturePeerId).num;
  const response = await c.post('/api/debug/invoke', { action: 'send_private_msg', params: { user_id: userId, message: 'Fixture debug send' } });
  assert.equal(response.status, 200);
  const result = await response.json() as InvokeResult;
  assert.equal(result.response.retcode, 1504, 'still inflight at the deadline');
  const key = (result.response.data as { idempotency_key: string }).idempotency_key;
  assert.match(key, /^debug-[0-9a-f-]{36}$/);
  assert.deepEqual(result.sendStages!.map(s => s.state), ['submitting', 'inflight']);

  const sendId = (await (await fetch(`${c.fake.url}/v1/accounts/${c.fake.accountId}/sends/by-idempotency-key?key=${encodeURIComponent(`panel:${key}#0`)}`, { headers: { Authorization: `Bearer ${c.fake.token}` } })).json()).id as string;
  c.fake.control.driveSend(sendId, 'accepted', { localMessageId: 'fixture_debug_sent' });
  await until(() => state.frames.some(f => f.event === 'send-status' && (f.data as SendStatusResult).idempotency_key === key && (f.data as SendStatusResult).state === 'accepted'), 'send-status accepted');

  const logs = await c.get<Page<LogLine>>('/api/logs?source=panel-debug');
  assert.equal(logs.items.length, 1);
  assert.match(logs.items[0].text, /^debug invoke send_private_msg as panel: retcode 1504/);
  assert.ok(!logs.items[0].text.includes('Fixture debug send'), 'no message body in logs');
  // A read-only action is logged too, but has no send stages.
  const info = await (await c.post('/api/debug/invoke', { action: 'get_login_info', params: {} })).json() as InvokeResult;
  assert.equal(info.sendStages, undefined);
  assert.equal((await c.get<Page<LogLine>>('/api/logs?source=panel-debug')).items.length, 2);
  assert.equal((await c.get<Page<LogLine>>('/api/logs?source=pipeline')).items.some(l => l.text.startsWith('action_call_')), false);
});

test('wsServer endpoint reports listening / connected from its transport', async t => {
  const c = await composed(t);
  const state = async () => (await c.get<Endpoint[]>('/api/endpoints')).find(e => e.id === 'fixture_ws')!.state;
  assert.equal(await state(), 'listening');
  const ws = await c.connect();
  await until(async () => true, 'tick');
  assert.equal(await state(), 'connected');
  ws.terminate();
  for (let i = 0; i < 100 && await state() !== 'listening'; i++) await delay(10);
  assert.equal(await state(), 'listening');
});

test('activity payloads are sanitised summaries; delivery rows carry the OneBot event type', async t => {
  const c = await composed(t);
  const ws = await c.connect(); void ws;
  const debug = await sse(c.base, '/api/debug/stream', c.cookie); c.closers.push(debug.close);
  await until(() => debug.frames.some(f => f.event === 'ready'), 'debug ready');
  c.fake.control.commitMessage({ id: 'fixture_inbound_f3', threadId: fixtureGroupId, senderId: fixturePeerId, body: 'Fixture private words' });
  await until(() => debug.frames.some(f => f.event === 'event' && (f.data as ActivityRow).summary === 'accepted'), 'delivery row');
  const upstream = debug.frames.find(f => f.event === 'upstream' && (f.data as ActivityRow).label === 'message.committed')!.data as ActivityRow;
  const delivery = debug.frames.find(f => f.event === 'event')!.data as ActivityRow;
  assert.equal(delivery.label, 'message.group');
  assert.equal(delivery.cursor, upstream.cursor, 'upstream row links to the event it produced');
  const event = (delivery.payload as { event: Record<string, unknown> }).event;
  assert.equal(typeof event.message_id, 'number');
  assert.equal(event.raw_message, undefined);
  assert.ok((event.message as { type: string }[]).every(s => Object.keys(s).join() === 'type'));
  const all = JSON.stringify(debug.frames);
  assert.ok(!all.includes('Fixture private words'), 'includeBody=false keeps message text out of activity');
  assert.ok(!all.includes(c.fake.token), 'no upstream token');
});

test('EndpointObserver maps transport inspect to states and logs only changes', () => {
  const rows: Omit<EndpointLogRow, 'id'>[] = [], lines: string[] = [];
  const o = new EndpointObserver({ appendLog: row => rows.push(row), log: text => lines.push(text) });
  const ws = { enabled: true, type: 'wsClient' } as EndpointConfig;
  const probe = (reverseState: string) => ({ config: ws, running: true, inspect: { listening: false, eventConnections: reverseState === 'open' ? 1 : 0, inboundConnections: 0, reverseState } });
  assert.equal(o.state('r', probe('connecting')), 'connecting');
  o.observe('r', probe('connecting'));
  o.observe('r', probe('connecting'));
  o.observe('r', probe('open'));
  assert.equal(o.state('r', probe('connecting')), 'reconnecting', 'lost after having connected');
  o.observe('r', probe('connecting'));
  assert.deepEqual(rows.map(r => [r.kind, r.name, r.result]), [['conn', 'connecting', 'info'], ['conn', 'connected', 'ok'], ['conn', 'reconnecting', 'failed']]);
  assert.equal(lines.length, 2);
  assert.equal(o.state('d', { config: { ...ws, enabled: false }, running: false, inspect: undefined }), 'disabled');
  assert.equal(o.state('e', { config: ws, running: false, inspect: undefined }), 'error');
  const post = { enabled: true, type: 'httpPost' } as EndpointConfig;
  assert.equal(o.state('p', { config: post, running: true, inspect: undefined }), 'running');
  o.posted('p', 'not_sent'); assert.equal(o.state('p', { config: post, running: true, inspect: undefined }), 'reconnecting');
  o.posted('p', 'accepted'); assert.equal(o.state('p', { config: post, running: true, inspect: undefined }), 'connected');
});

test('sanitize drops secrets always and content unless includeBody', () => {
  const value = { access_token: 'x', params: { user_id: 1, message: [{ type: 'text', data: { text: 'hi' } }], token: 'y' }, raw_message: 'hi', nested: { text: 'hi', id: 'a' } };
  assert.deepEqual(sanitize(value, false), { params: { user_id: 1, message: [{ type: 'text' }] }, nested: { id: 'a' } });
  assert.deepEqual(sanitize(value, true), { params: { user_id: 1, message: [{ type: 'text', data: { text: 'hi' } }] }, raw_message: 'hi', nested: { text: 'hi', id: 'a' } });
  const long = sanitize({ items: Array.from({ length: 25 }, (_, i) => i) }, true) as { items: unknown[] };
  assert.equal(long.items.length, 21);
  assert.equal(oneBotLabel({ post_type: 'notice', notice_type: 'group_recall' }), 'notice.group_recall');
});

test('DebugSendTracker publishes changes and stops following settled sends', async () => {
  let state = 'inflight'; const published: string[] = [];
  const tracker = new DebugSendTracker({ status: async (_e, key) => ({ idempotency_key: key, state, needs_review: false, parts: [] }), publish: s => published.push(s.state) });
  assert.deepEqual((await tracker.begin('panel', 'debug-a', Date.now()))!.map(s => s.state), ['submitting', 'inflight']);
  await tracker.refresh(); assert.deepEqual(published, []);
  state = 'accepted'; await tracker.refresh(); assert.deepEqual(published, ['accepted']);
  assert.equal(tracker.size, 0);
  const missing = new DebugSendTracker({ status: async () => { throw new Error('send_not_found'); }, publish: () => {} });
  assert.equal(await missing.begin('panel', 'x', Date.now()), undefined);
});

test('wsServer rejecting a wrong token shows auth_failed with one conn log, cleared by a good connection', async t => {
  const c = await composed(t);
  await c.runtime.config.patchEndpoint('fixture_ws', c.runtime.config.revision, { 'endpoints[].accessToken': 'fixture_endpoint_token' });
  const port = () => (c.runtime.endpointAddress('fixture_ws') as { port: number }).port;
  await until(() => c.runtime.endpointAddress('fixture_ws'), 'restarted');
  const state = async () => (await c.get<Endpoint[]>('/api/endpoints')).find(e => e.id === 'fixture_ws')!.state;
  for (let i = 0; i < 2; i++) {
    const bad = new WebSocket(`ws://127.0.0.1:${port()}/`, { headers: { Authorization: 'Bearer fixture_wrong' } });
    await once(bad, 'error');
  }
  assert.equal(await state(), 'auth_failed');
  const logs = await c.get<Page<{ kind: string; name: string }>>('/api/endpoints/fixture_ws/logs?pageSize=50');
  assert.equal(logs.items.filter(l => l.kind === 'conn' && l.name === 'auth_failed').length, 1, 'repeated rejections log once');
  const good = new WebSocket(`ws://127.0.0.1:${port()}/`, { headers: { Authorization: 'Bearer fixture_endpoint_token' } });
  c.closers.push(() => good.terminate()); await once(good, 'open');
  for (let i = 0; i < 100 && await state() !== 'connected'; i++) await delay(10);
  assert.equal(await state(), 'connected');
  assert.ok((await c.get<Page<{ kind: string; name: string }>>('/api/endpoints/fixture_ws/logs?pageSize=50')).items.some(l => l.kind === 'conn' && l.name === 'connected'));
});
