import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { startManagerFakeNative, FIXTURE_BOOTSTRAP, FIXTURE_PASSWORD, FIXTURE_NATIVE_TOKEN, FIXTURE_PNG } from './manager-fake-native.ts';

async function harness(t, options = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'onebot-manager-'));
  const webRoot = join(root, 'web'); mkdirSync(webRoot, { mode: 0o700, recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Synthetic dashboard</title><div id="root"></div>');
  let runtime = { starts: 0, closes: 0, failure: null };
  const startGateway = options.startGateway ?? (async () => {
    runtime.starts++;
    if (runtime.failure) throw Object.assign(new Error('Must not leak arbitrary upstream text'), { code: runtime.failure });
    return { close: async () => { runtime.closes++; }, inspect: () => ({ startedAt: new Date().toISOString(), closed: false, halted: null,
      status: { online: true, good: true, wechat: { pending_events: 3, last_error: null } },
      storage: { mappedMessages: 12, pendingEvents: 3, cursor: '2' }, transport: { listening: true, activeActions: 0 } }) };
  });
  let manager = await startManager({ dataRoot: root, webRoot, host: '127.0.0.1', port: 0, env: {},
    bootstrapToken: FIXTURE_BOOTSTRAP, startGateway, allowEphemeralPorts: true, ...options });
  let base = `http://127.0.0.1:${manager.address().port}`, cookie, csrf;
  async function call(path, { method = 'GET', data, origin = base, auth = true, csrfValue = csrf, headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, { method, redirect: 'manual',
      headers: { ...(auth && cookie ? { Cookie: cookie } : {}), ...(origin === null ? {} : { Origin: origin }),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(csrfValue ? { 'X-CSRF-Token': csrfValue } : {}), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data) });
    const bytes = Buffer.from(await response.arrayBuffer());
    let value; try { value = JSON.parse(bytes.toString('utf8')); } catch { value = null; }
    return { response, status: response.status, value, bytes };
  }
  async function bootstrap() {
    const result = await call('/api/session/bootstrap', { method: 'POST', auth: false, data: { bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD } });
    assert.equal(result.status, 200, JSON.stringify(result.value));
    cookie = result.response.headers.get('set-cookie').split(';')[0]; csrf = result.value.csrfToken;
    return result;
  }
  async function configure(fake, patch = {}) {
    const result = await call('/api/config');
    const config = result.value.config;
    config.native.url = fake.url; config.native.token = FIXTURE_NATIVE_TOKEN; config.native.accountId = 'fixture-account';
    config.gateway.autoStart = false;
    Object.assign(config, patch);
    const saved = await call('/api/config', { method: 'PUT', data: { revision: result.value.revision, config, apply: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.value)); return saved;
  }
  t.after(async () => { await manager.close(); if (!options.root) rmSync(root, { recursive: true, force: true }); });
  return { root, webRoot, runtime, call, bootstrap, configure, get manager() { return manager; }, get csrf() { return csrf; },
    async restart() { await manager.close(); manager = await startManager({ dataRoot: root, webRoot, host: '127.0.0.1', port: 0, env: {}, startGateway, allowEphemeralPorts: true }); base = `http://127.0.0.1:${manager.address().port}`; cookie = null; csrf = null; },
    async login(password = FIXTURE_PASSWORD) {
      const result = await call('/api/session/login', { method: 'POST', auth: false, data: { password } });
      if (result.status === 200) { cookie = result.response.headers.get('set-cookie').split(';')[0]; csrf = result.value.csrfToken; }
      return result;
    } };
}

test('manager starts unconfigured; independent auth, cookie, CSRF, Host and Origin boundaries', async t => {
  const h = await harness(t);
  assert.equal((await h.call('/')).status, 200);
  assert.equal((await h.call('/api/session')).value.initialized, false);
  assert.equal((await h.call('/api/config')).status, 401);
  assert.equal((await h.call('/api/config', { headers: { Authorization: `Bearer ${FIXTURE_NATIVE_TOKEN}` } })).status, 401);
  assert.equal((await h.call('/api/session/bootstrap', { method: 'POST', data: { bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD }, origin: 'http://evil.invalid' })).status, 403);
  const initialized = await h.bootstrap();
  assert.equal(initialized.value.managed, false);
  assert.match(initialized.response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Path=\//);
  assert.equal((await h.call('/api/session')).value.authenticated, true);
  const rejectedHost = await new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port: h.manager.address().port, path: '/api/session', headers: { Host: 'evil.invalid' } }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)); });
    req.once('error', reject);
  });
  assert.equal(rejectedHost, 403);
  assert.equal((await h.call('/api/session/logout', { method: 'POST', data: {}, csrfValue: 'wrong' })).status, 403);
  assert.equal((await h.call('/api/session/logout', { method: 'POST', data: {}, origin: null })).status, 403);
  const status = await h.call('/api/status');
  assert.equal(status.value.setup.phase, 'native'); assert.equal(h.runtime.starts, 0);
  assert.ok(initialized.response.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const stored = readFileSync(join(h.root, 'manager/auth.json'), 'utf8');
  for (const secret of [FIXTURE_PASSWORD, FIXTURE_BOOTSTRAP, h.csrf]) assert.ok(!stored.includes(secret));
  assert.equal(statSync(join(h.root, 'manager/auth.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(h.root, 'manager')).mode & 0o777, 0o700);
  assert.equal((await h.call('/api/session/logout', { method: 'POST', data: {} })).status, 200);
  assert.equal((await h.call('/api/status')).status, 401);
  const signedIn = await h.login();
  assert.equal(signedIn.status, 200); assert.equal(signedIn.value.managed, false);
  assert.equal((await h.call('/api/session/password', { method: 'POST', data: { currentPassword: FIXTURE_PASSWORD, newPassword: 'Replacement-synthetic-password-12!' } })).status, 200);
  assert.equal((await h.call('/api/config')).status, 401);
  assert.equal((await h.login('Replacement-synthetic-password-12!')).status, 200);
});

test('wildcard manager accepts its connected numeric interface but not arbitrary or forwarded authorities', async t => {
  const h = await harness(t, { host: '0.0.0.0' });
  const port = h.manager.address().port;
  const base = `http://127.0.0.2:${port}`;
  const session = await fetch(`${base}/api/session`);
  assert.equal(session.status, 200);
  assert.equal((await session.json()).initialized, false);
  const bootstrap = await fetch(`${base}/api/session/bootstrap`, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD }),
  });
  assert.equal(bootstrap.status, 200);
  const csrf = (await bootstrap.json()).csrfToken;
  const cookie = bootstrap.headers.get('set-cookie').split(';')[0];
  const status = await fetch(`${base}/api/status`, { headers: { Cookie: cookie, Origin: base } });
  assert.equal(status.status, 200);
  assert.deepEqual((await status.json()).system.listening, { host: '0.0.0.0', port });
  const crossSite = await fetch(`${base}/api/session/logout`, {
    method: 'POST', headers: { Cookie: cookie, Origin: 'http://evil.invalid', 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(crossSite.status, 403);
  // Host must match the interface actually reached, not another local IP.
  for (const host of [`127.0.0.3:${port}`, `evil.invalid:${port}`, '127.0.0.2:1']) {
    const code = await new Promise((resolve, reject) => {
      const request = http.get({ hostname: '127.0.0.2', port, path: '/api/session', headers: {
        Host: host, Forwarded: `host=127.0.0.2:${port}`, 'X-Forwarded-Host': `127.0.0.2:${port}`,
      } }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
      request.once('error', reject);
    });
    assert.equal(code, 403);
  }
});

test('settings and preferences persist atomically with redaction, CAS, locks and honest saved/apply errors', async t => {
  const fake = await startManagerFakeNative({ online: true }); t.after(() => fake.close());
  const h = await harness(t); await h.bootstrap(); await h.configure(fake);
  const got = await h.call('/api/config');
  assert.equal(got.value.config.native.token, ''); assert.equal(got.value.secretState['native.token'].configured, true);
  assert.ok(got.value.lockedFields.includes('system.port'));
  assert.equal((await h.call('/api/config', { method: 'PUT', data: { revision: 0, config: got.value.config, apply: false } })).status, 409);
  const config = got.value.config; config.gateway.maxPending = 123;
  const saved = await h.call('/api/config', { method: 'PUT', data: { revision: got.value.revision, config, apply: false } });
  assert.equal(saved.value.saved, true); assert.equal(saved.value.applied, false);
  assert.ok(readFileSync(join(h.root, 'manager/settings.json'), 'utf8').includes(FIXTURE_NATIVE_TOKEN));
  assert.equal(statSync(join(h.root, 'manager/settings.json')).mode & 0o777, 0o600);
  let p = (await h.call('/api/preferences')).value;
  p.preferences.appearance.mode = 'dark'; p.preferences.appearance.scale = 1.1;
  const pref = await h.call('/api/preferences', { method: 'PUT', data: p }); assert.equal(pref.value.saved, true);
  assert.equal((await h.call('/api/preferences', { method: 'PUT', data: p })).status, 409);
  const invalid = structuredClone(pref.value.preferences); invalid.appearance.customCss = 'body{}';
  assert.equal((await h.call('/api/preferences', { method: 'PUT', data: { revision: pref.value.revision, preferences: invalid } })).status, 400);
  h.runtime.failure = 'binding_mismatch';
  const started = await h.call('/api/gateway/start', { method: 'POST', data: {} }); assert.equal(started.value.state, 'blocked');
  assert.equal((await h.call('/api/config')).value.applyErrors[0].code, 'binding_mismatch');
  h.runtime.failure = null;
  assert.equal((await h.call('/api/gateway/start', { method: 'POST', data: {} })).value.state, 'running');
  const status = (await h.call('/api/status')).value;
  assert.equal(status.gateway.inspection.storage.mappedMessages, 12);
  const logs = (await h.call('/api/logs')).bytes.toString();
  for (const secret of [FIXTURE_NATIVE_TOKEN, FIXTURE_PASSWORD, FIXTURE_BOOTSTRAP]) assert.ok(!logs.includes(secret));
  assert.equal((await h.call('/api/logs?after=1e3')).status, 400);
  await h.restart(); assert.equal((await h.call('/api/session')).value.authenticated, false); await h.login();
  assert.equal((await h.call('/api/config')).value.config.gateway.maxPending, 123);
  assert.equal((await h.call('/api/preferences')).value.preferences.appearance.mode, 'dark');
});

test('native exact login body, generation fencing, expiry, cancellation and explicit manual replacement', async t => {
  const fake = await startManagerFakeNative(); t.after(() => fake.close());
  const h = await harness(t); await h.bootstrap(); await h.configure(fake);
  const input = { requestId: 'synthetic-login-intent-0001', strategy: 'qr' };
  const started = await h.call('/api/login/start', { method: 'POST', data: input });
  assert.equal(started.status, 200, JSON.stringify(started.value));
  assert.equal(started.value.attempt.state, 'awaiting_scan'); assert.equal(started.value.confirmedOnline, false);
  const id = started.value.attempt.id;
  const post = fake.calls.find(call => call.method === 'POST' && call.path.endsWith('/login-attempts'));
  assert.deepEqual(post.body, { strategy: 'qr', qrRefresh: { mode: 'auto', maxRefreshes: 3 }, allowQr: true, forceQr: false, timeoutSeconds: 180, computerName: 'WeChat Gateway' });
  assert.equal(post.key, input.requestId);
  const png = await h.call(`/api/login/qr?attemptId=${id}&generation=1`); assert.equal(png.status, 200); assert.deepEqual(png.bytes, FIXTURE_PNG);
  assert.equal(png.response.headers.get('cache-control'), 'no-store');
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: input })).status, 200);
  assert.equal(fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts')).length, 1);
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: { ...input, timeoutSeconds: 200 } })).status, 409);
  fake.state.generationRace = true;
  assert.equal((await h.call(`/api/login/qr?attemptId=${id}&generation=1`)).status, 409); fake.state.generationRace = false;
  let snapshot = (await h.call('/api/login')).value; assert.equal(snapshot.attempt.qrGeneration, 2);
  fake.update(id, 'awaiting_approval', { qrGeneration: 2, qrAvailable: true, expiresAt: Math.floor(Date.now() / 1000) + 180, lanChallenge: 'waiting_for_phone' });
  assert.equal((await h.call('/api/login/refresh', { method: 'POST', data: { requestId: 'synthetic-replacement-0001', attemptId: id, generation: 2 } })).status, 409);
  const cancelled = await h.call('/api/login/cancel', { method: 'POST', data: { attemptId: id } }); assert.equal(cancelled.value.attempt.state, 'cancelled');
  const refreshed = await h.call('/api/login/refresh', { method: 'POST', data: { requestId: 'synthetic-replacement-0001', attemptId: id, generation: 2 } });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.value)); assert.notEqual(refreshed.value.attempt.id, id);
  const nextId = refreshed.value.attempt.id;
  const loginPosts = fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts'));
  assert.equal(loginPosts.length, 2);
  assert.equal(new Set(loginPosts.map(call => call.key)).size, 2, 'every new login attempt owns a fresh Idempotency-Key');
  fake.update(nextId, 'awaiting_scan', { qrGeneration: 1, qrAvailable: true, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  snapshot = (await h.call('/api/login')).value; assert.equal(snapshot.attempt.qrAvailable, false);
  assert.equal((await h.call(`/api/login/qr?attemptId=${nextId}&generation=1`)).status, 409);
  fake.update(nextId, 'succeeded', { method: 'approved_login', profile: { token: 'must-never-forward' } });
  snapshot = (await h.call('/api/login')).value; assert.equal(snapshot.confirmedOnline, true);
  assert.ok(!JSON.stringify(snapshot).includes('must-never-forward'));
  assert.equal((await h.call('/api/gateway/start', { method: 'POST', data: {} })).value.state, 'running');
  assert.equal((await h.call('/api/account/logout-local', { method: 'POST', data: { confirm: false } })).status, 400);
  assert.equal((await h.call('/api/account/logout-local', { method: 'POST', data: { confirm: true } })).value.serverRevocation, 'not_requested');
  assert.equal(h.runtime.closes, 1);
});

test('every new login attempt uses a fresh key while same-attempt retries stay idempotent', async t => {
  const fake = await startManagerFakeNative(); t.after(() => fake.close());
  const h = await harness(t); await h.bootstrap(); await h.configure(fake);
  const first = { requestId: 'fixture-new-login-attempt-0001', strategy: 'qr' };
  const second = { requestId: 'fixture-new-login-attempt-0002', strategy: 'qr' };
  const started = await h.call('/api/login/start', { method: 'POST', data: first });
  fake.update(started.value.attempt.id, 'expired');
  await h.call('/api/login');
  const replacement = await h.call('/api/login/start', { method: 'POST', data: second });
  assert.equal(replacement.status, 200);
  assert.notEqual(replacement.value.attempt.id, started.value.attempt.id);
  await h.call('/api/login/start', { method: 'POST', data: second });
  const posts = fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts'));
  assert.deepEqual(posts.map(call => call.key), [first.requestId, second.requestId]);
});

test('unknown login acceptance survives restart; no GET or startup mutation retries; explicit same-key recovery', async t => {
  const fake = await startManagerFakeNative({ dropLogin: true }); t.after(() => fake.close());
  const h = await harness(t); await h.bootstrap(); await h.configure(fake);
  const input = { requestId: 'synthetic-unknown-intent-001', strategy: 'qr' };
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: input })).status, 502);
  assert.equal((await h.call('/api/login')).value.intent.unknownAcceptance, true);
  const count = () => fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts')).length;
  assert.equal(count(), 1);
  await h.restart(); await h.login();
  assert.equal((await h.call('/api/login')).value.intent.unknownAcceptance, true); assert.equal(count(), 1);
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: { ...input, requestId: 'synthetic-other-intent-0001' } })).status, 409);
  fake.state.dropLogin = false;
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: input })).value.intent.unknownAcceptance, false);
  assert.equal(fake.operations.size, 1); assert.equal(count(), 2);
  const recoveryPosts = fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts'));
  assert.equal(recoveryPosts[0].key, recoveryPosts[1].key, 'recovery of the same attempt retains its original key');
});

test('native forbidden, malformed PNG, success without online confirmation, and stable create reconciliation', async t => {
  const fake = await startManagerFakeNative(); t.after(() => fake.close());
  const h = await harness(t); await h.bootstrap(); await h.configure(fake);
  fake.state.forbidden = true;
  const forbidden = await h.call('/api/accounts'); assert.equal(forbidden.status, 502); assert.equal(forbidden.value.error.code, 'forbidden');
  fake.state.forbidden = false;
  const op = (await h.call('/api/login/start', { method: 'POST', data: { requestId: 'synthetic-mime-intent-001', strategy: 'qr' } })).value.attempt;
  fake.state.badPng = true; assert.equal((await h.call(`/api/login/qr?attemptId=${op.id}&generation=1`)).status, 502);
  fake.update(op.id, 'succeeded', { method: 'approved_login' });
  fake.accounts.get('fixture-account').authenticated = false;
  assert.equal((await h.call('/api/login')).value.confirmedOnline, false);
  assert.equal((await h.call('/api/gateway/start', { method: 'POST', data: {} })).value.state, 'blocked');
  fake.state.dropCreate = true;
  assert.equal((await h.call('/api/accounts', { method: 'POST', data: { alias: 'created-fixture' } })).status, 502);
  const creates = fake.calls.filter(call => call.method === 'POST' && call.path === '/v1/accounts'); assert.equal(creates.length, 1);
  const reconciled = await h.call('/api/accounts', { method: 'POST', data: { alias: 'created-fixture' } });
  assert.equal(reconciled.status, 200); assert.equal(reconciled.value.id, creates[0].body.id);
  assert.equal(fake.calls.filter(call => call.method === 'POST' && call.path === '/v1/accounts').length, 1);
});

test('static paths and private state ownership reject traversal, symlinks and concurrent managers', async t => {
  const h = await harness(t); await h.bootstrap();
  symlinkSync(join(h.root, 'manager/auth.json'), join(h.webRoot, 'leak.json'));
  assert.equal((await h.call('/leak.json')).status, 404);
  assert.equal((await h.call('/%2e%2e%2fmanager/auth.json')).status, 404);
  assert.equal((await h.call('/src/manager.js')).status, 503);
  await assert.rejects(startManager({ dataRoot: h.root, port: 0, env: {}, allowEphemeralPorts: true }), { code: 'manager_locked' });
  assert.equal((await h.call('/api/preferences')).status, 200);
  const root = mkdtempSync(join(tmpdir(), 'manager-unsafe-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  chmodSync(root, 0o755); await assert.rejects(startManager({ dataRoot: root }), { code: 'unsafe_storage' });
});

test('password login failures are throttled and environment secret values never read back', async t => {
  const fake = await startManagerFakeNative(); t.after(() => fake.close());
  const h = await harness(t, { env: { WECHAT_URL: fake.url, WECHAT_TOKEN: FIXTURE_NATIVE_TOKEN, WECHAT_ACCOUNT_ID: 'fixture-account' } });
  await h.bootstrap();
  const config = (await h.call('/api/config')).value;
  assert.equal(config.secretState['native.token'].source, 'environment');
  assert.ok(config.lockedFields.includes('native.accountId'));
  config.config.native.accountId = 'other';
  assert.equal((await h.call('/api/config', { method: 'PUT', data: { revision: config.revision, config: config.config, apply: false } })).status, 409);
  await h.call('/api/session/logout', { method: 'POST', data: {} });
  for (let i = 0; i < 5; i++) assert.equal((await h.login('wrong-synthetic-password')).status, 401);
  assert.equal((await h.login()).status, 429);
});
