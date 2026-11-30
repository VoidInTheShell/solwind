import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { startSolwind } from '../src/runtime/solwind.ts';
import type { Message } from '../src/contract/panel-api.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureGroupId, fixturePeerId } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown, name: string) {
  for (let i = 0; i < 500; i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out: ' + name);
}

/** Collects parsed SSE frames from an authenticated state stream. */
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
  const messages = () => frames.filter(f => f.event === 'message').map(f => f.data as Message);
  return { frames, messages, close: () => abort.abort() };
}

test('state stream pushes recorded and updated message projections, honouring includeBody', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c4-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0,
      'messageLog.enabled': true, 'messageLog.includeBody': true, 'messageLog.persist': true,
      'reliability.initialCursor': 'zero', 'upstream.statusIntervalMs': 60000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20' } });
  let stream: Awaited<ReturnType<typeof stateStream>> | undefined;
  t.after(async () => { stream?.close(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  await runtime.config.createEndpoint({ 'endpoints[].id': 'fixture_ws', 'endpoints[].name': 'Fixture WS', 'endpoints[].type': 'wsServer',
    'endpoints[].enabled': true, 'endpoints[].host': '127.0.0.1', 'endpoints[].port': 0, 'endpoints[].heartbeatIntervalMs': 0 });
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  stream = await stateStream(base, cookie);
  await until(() => stream!.frames.some(f => f.event === 'ready'), 'ready');
  fake.control.seed({ contacts: [{ id: fixturePeerId }], groups: [{ id: fixtureGroupId }] });

  fake.control.commitMessage({ id: 'fixture_push_1', threadId: fixtureGroupId, senderId: fixturePeerId, body: 'Fixture pushed text' });
  await until(() => stream!.messages().some(m => m.id === 'fixture_push_1'), 'message event');
  const pushed = stream.messages().find(m => m.id === 'fixture_push_1')!;
  assert.equal(pushed.body, 'Fixture pushed text');
  assert.equal(pushed.kind, 'M01');
  assert.equal(pushed.thread.id, fixtureGroupId);
  // Pushed after intake commits, so the row already shows its outbox delivery, same as the list.
  assert.deepEqual(pushed.deliveries.map(d => d.endpoint), ['fixture_ws']);
  const listed = (await (await fetch(base + '/api/messages', { headers: { Cookie: cookie } })).json()).items.find((m: Message) => m.id === 'fixture_push_1');
  assert.deepEqual(pushed, listed);

  // An update of the same message (recall) is pushed again under the same id: same bubble, original
  // content kept, only marked recalled.
  fake.control.updateMessage('fixture_push_1', { recall: { observedAt: new Date().toISOString() }, body: '[Message recalled]' });
  await until(() => stream!.messages().some(m => m.id === 'fixture_push_1' && m.recalled === true), 'recall update event');
  const recalledPush = stream.messages().filter(m => m.id === 'fixture_push_1').at(-1)!;
  assert.equal(recalledPush.kind, 'M01'); assert.equal(recalledPush.body, 'Fixture pushed text'); assert.ok(recalledPush.recalledAt);

  // includeBody off: the pushed row never carries the body.
  await runtime.config.patchGlobal(runtime.config.revision, { 'messageLog.includeBody': false });
  fake.control.commitMessage({ id: 'fixture_push_2', threadId: fixtureGroupId, senderId: fixturePeerId, body: 'Fixture hidden text' });
  await until(() => stream!.messages().some(m => m.id === 'fixture_push_2'), 'second message event');
  assert.equal(stream.messages().find(m => m.id === 'fixture_push_2')!.body, '');
  assert.ok(!JSON.stringify(stream.frames).includes('Fixture hidden text'));
});

test('state stream pushes nothing while messageLog is disabled', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c4-off-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  const runtime = await startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0, 'messageLog.enabled': false,
      'reliability.initialCursor': 'zero', 'upstream.statusIntervalMs': 60000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20' } });
  let stream: Awaited<ReturnType<typeof stateStream>> | undefined;
  t.after(async () => { stream?.close(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${runtime.panel.port}`;
  const login = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  stream = await stateStream(base, cookie);
  fake.control.seed({ contacts: [{ id: fixturePeerId }] });
  fake.control.commitMessage({ id: 'fixture_push_off', threadId: fixturePeerId, body: 'Fixture off text' });
  const consumer = runtime.intake.consumer;
  await until(() => runtime.store.cursor(consumer).acked !== '0' && runtime.store.cursor(consumer).acked === runtime.store.cursor(consumer).persisted && runtime.store.cursor(consumer).persisted !== '0', 'event accepted');
  await delay(50);
  assert.equal(stream.messages().length, 0);
});
