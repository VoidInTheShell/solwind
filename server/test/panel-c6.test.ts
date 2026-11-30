import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { PanelClient } from '../src/panel/client.ts';
import { ConfigStore } from '../src/config/store.ts';
import { ContractStore } from '../src/store/contract-store.ts';
import { startSolwind } from '../src/runtime/solwind.ts';
import type { NativeEvent, NativeOperation, NativePort } from '../src/contract/native.ts';
import type { ClientState, LoginAttempt, Session } from '../src/contract/panel-api.ts';
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { fixtureSelfId } from './support/fake-agent-wechat/fixtures.ts';

async function until(check: () => unknown, name: string, ms = 8000) {
  for (let i = 0; i < ms / 10; i++) { if (await check()) return; await delay(10); }
  assert.fail('Timed out: ' + name);
}

test('login-state mapping: every upstream login state maps to a panel step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c6-map-'));
  try {
    const client = new PanelClient({} as NativePort, new ConfigStore({ dataDir: dir }), {} as ConstructorParameters<typeof PanelClient>[2]);
    const op = (state: string, result: Record<string, unknown> = {}): NativeOperation => ({ id: 'op_fixture', kind: 'login', state, result } as unknown as NativeOperation);
    const step = (state: string, result?: Record<string, unknown>) => client.attempt(op(state, result)).step;
    for (const s of ['queued', 'starting', 'submitting']) assert.equal(step(s), 'starting', s);
    assert.equal(step('awaiting_scan', { qrAvailable: true, qrGeneration: 2 }), 'awaiting_scan');
    assert.equal(step('awaiting_scan', { qrAvailable: false }), 'starting', 'no QR yet');
    assert.equal(step('awaiting_approval'), 'awaiting_approval');
    for (const s of ['authenticating', 'resuming', 'running']) assert.equal(step(s), 'authenticating', s);
    for (const s of ['expired', 'failed', 'rejected', 'cancelled', 'needs_login']) assert.equal(step(s), 'expired', s);
    assert.equal(client.attempt(op('expired', { reason: 'attempt_deadline' })).reason, 'attempt_deadline');
    assert.equal(client.attempt(op('failed', { code: 'login_poll_failed' })).reason, 'login_poll_failed');
    assert.equal(client.attempt(op('rejected')).reason, 'rejected');
    assert.equal(client.attempt(op('awaiting_scan')).reason, undefined, 'reason only on expired');
    // Unknown future states keep the previous step instead of falling back to "waiting for scan".
    client.login = client.attempt(op('authenticating'));
    assert.equal(step('future_state'), 'authenticating');
    client.login = null;
    assert.equal(step('future_state'), 'starting');
    assert.equal(client.attempt(op('awaiting_scan', { qrGeneration: 3 })).qrUrl, '/api/client/login/qr?attemptId=op_fixture&generation=3');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('message_stats: counted in the intake transaction by direction, hourly buckets, retention, durable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c6-stats-'));
  let now = Date.parse('2026-11-30T10:20:00.000Z');
  const open = () => new ContractStore({ path: join(dir, 'solwind.sqlite'), now: () => now, messageRetentionDays: 30 });
  let seq = 0;
  const event = (kind: string, direction: string | undefined, createdAt: string): NativeEvent =>
    ({ cursor: String(++seq), kind, createdAt, data: { messageId: `fixture_message_${seq}`, threadId: 'wxid_fixture_alice', origin: 'live', ...(direction ? { direction } : {}) } } as NativeEvent);
  try {
    let store = open();
    store.acceptEvent('c', event('message.committed', 'incoming', '2026-11-30T10:05:00.000Z'), []);
    store.acceptEvent('c', event('message.committed', 'incoming', '2026-11-30T10:15:00.000Z'), []);
    store.acceptEvent('c', event('message.committed', 'outgoing', '2026-11-30T10:16:00.000Z'), []);
    store.acceptEvent('c', event('message.committed', 'incoming', '2026-11-30T08:59:59.000Z'), []);
    store.acceptEvent('c', event('message.updated', 'incoming', '2026-11-30T10:17:00.000Z'), []);
    store.acceptEvent('c', event('contact.updated', undefined, '2026-11-30T10:17:00.000Z'), []);
    // Same cursor again (replay before ACK) does not count twice.
    const replay = event('message.committed', 'incoming', '2026-11-30T10:18:00.000Z');
    store.acceptEvent('c', replay, []); store.acceptEvent('c', replay, []);
    // Older than retention: not counted.
    store.acceptEvent('c', event('message.committed', 'incoming', '2026-10-01T10:00:00.000Z'), []);

    const hourly = store.messageStats(24);
    assert.equal(hourly.length, 24);
    assert.equal(hourly[23].at, '2026-11-30T10:00:00.000Z');
    assert.equal(hourly[0].at, '2026-11-29T11:00:00.000Z');
    assert.deepEqual(hourly[23], { at: '2026-11-30T10:00:00.000Z', inbound: 3, outbound: 1 });
    assert.deepEqual(hourly[21], { at: '2026-11-30T08:00:00.000Z', inbound: 1, outbound: 0 });
    assert.equal(hourly.reduce((n, b) => n + b.inbound + b.outbound, 0), 5);
    assert.deepEqual(store.runtimeMetrics().hourly, hourly, 'overview metrics carry the same 24 buckets');
    store.close();

    store = open();
    assert.deepEqual(store.messageStats(24), hourly, 'counters survive reopen');
    now += 31 * 86400000;
    store.purgeExpired();
    now -= 31 * 86400000;
    assert.equal(store.messageStats(24).every(b => b.inbound === 0 && b.outbound === 0), true, 'purged past retention');
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function stateStream(base: string, cookie: string) {
  const abort = new AbortController();
  const response = await fetch(base + '/api/state/stream', { headers: { Cookie: cookie }, signal: abort.signal });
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
          const name = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (name && data) frames.push({ event: name, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  return { frames, logins: () => frames.filter(f => f.event === 'login').map(f => f.data as LoginAttempt | null), close: () => abort.abort() };
}

test('first-run onboarding: bootstrap, then the WeChat login steps are pushed live through syncing to online; login time persists', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-c6-onboarding-'));
  const fake = await createFakeAgentWechat();
  const tokenFile = join(dir, 'upstream-token'); writeFileSync(tokenFile, fake.token, { mode: 0o600 });
  // Fresh agent-wechat account: no own username, not logged in.
  fake.control.patchAccount({ ownUsername: null, authenticated: false, connection: 'disconnected', contactSyncReady: false });
  const start = () => startSolwind({ dataDir: dir, allowEphemeralPorts: true, bootstrapToken: 'fixture_bootstrap_token', log: () => {},
    initialOverrides: { 'upstream.mode': 'headless', 'upstream.url': fake.url, 'upstream.accountId': fake.accountId,
      'upstream.tokenFile': tokenFile, 'manager.host': '127.0.0.1', 'manager.port': 0, 'reliability.initialCursor': 'zero',
      'upstream.statusIntervalMs': 1000, 'upstream.consumerName': '', 'upstream.sse.reconnectBackoffMs': '10,20' } });
  let runtime = await start();
  let stream: Awaited<ReturnType<typeof stateStream>> | undefined;
  t.after(async () => { stream?.close(); await runtime.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${runtime.panel.port}`;

  // Step 1: not initialized → bootstrap token + new password signs the browser in.
  assert.equal((await (await fetch(base + '/api/session')).json()).initialized, false);
  const boot = await fetch(base + '/api/session/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ bootstrapToken: 'fixture_bootstrap_token', password: 'fixture_password_12345' }) });
  assert.equal(boot.status, 200);
  const session = await boot.json() as { initialized: boolean; authenticated: boolean; csrfToken: string };
  assert.deepEqual([session.initialized, session.authenticated], [true, true]);
  const cookie = boot.headers.get('set-cookie')!.split(';')[0];
  const headers = { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken };
  const client = async () => (await (await fetch(base + '/api/client', { headers: { Cookie: cookie } })).json()) as ClientState;

  // Step 2: WeChat not logged in yet → first_run; a login attempt starts at awaiting_scan.
  await until(async () => (await client()).daemon.kind === 'ready', 'daemon ready');
  assert.equal((await client()).session?.kind, 'first_run');
  assert.equal((await client()).account?.since, '', 'no login time before logging in');
  stream = await stateStream(base, cookie);
  const started = await fetch(base + '/api/client/login', { method: 'POST', headers, body: '{}' });
  assert.equal(started.status, 202);
  const attempt = await started.json() as LoginAttempt;
  assert.equal(attempt.step, 'awaiting_scan');

  const pushed = async (step: string) => until(() => stream!.logins().some(l => l?.step === step), `pushed ${step}`);
  fake.control.driveOperation(attempt.id, 'awaiting_approval', { qrGeneration: 1, qrAvailable: true });
  await pushed('awaiting_approval');
  fake.control.driveOperation(attempt.id, 'authenticating', {});
  await pushed('authenticating');
  assert.equal((await client()).login?.step, 'authenticating', 'GET /api/client agrees with the push');

  // Phone confirmed, login succeeded, initial contact sync still running → syncing.
  fake.control.driveOperation(attempt.id, 'succeeded', {});
  fake.control.patchAccount({ ownUsername: fixtureSelfId, contactSyncReady: false });
  await pushed('syncing');
  const syncing = stream.frames.findLast(f => f.event === 'session')!.data as Session;
  assert.equal(syncing.kind, 'online', 'account is online while the initial sync runs');

  // Sync done → attempt cleared, online view.
  fake.control.patchAccount({ contactSyncReady: true });
  await until(() => stream!.logins().at(-1) === null, 'login cleared after sync');
  const online = await client();
  assert.equal(online.session?.kind, 'online');
  assert.equal(online.login, null);
  const since = online.account!.since;
  assert.ok(since && Date.parse(since) <= Date.now(), 'login time recorded');
  assert.deepEqual(stream.logins().filter(Boolean).map(l => l!.step).filter((s, i, a) => a.indexOf(s) === i),
    ['awaiting_approval', 'authenticating', 'syncing'], 'steps pushed in order');

  // Restart keeps this login's start time.
  stream.close(); stream = undefined;
  await runtime.close(); runtime = await start();
  const base2 = `http://127.0.0.1:${runtime.panel.port}`;
  const relogin = await fetch(base2 + '/api/session/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base2 }, body: JSON.stringify({ password: 'fixture_password_12345' }) });
  const cookie2 = relogin.headers.get('set-cookie')!.split(';')[0];
  const client2 = async () => (await (await fetch(base2 + '/api/client', { headers: { Cookie: cookie2 } })).json()) as ClientState;
  await until(async () => (await client2()).session?.kind === 'online', 'online after restart');
  assert.equal((await client2()).account?.since, since, 'login time survives restart');

  // Logout clears it.
  fake.control.setConnection('disconnected', false);
  await until(async () => (await client2()).account?.since === '', 'login time cleared on logout');
  assert.equal(runtime.store.loginSince(), null);
});
