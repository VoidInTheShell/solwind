import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { FIXTURE_NATIVE_TOKEN, FIXTURE_BOOTSTRAP, FIXTURE_PASSWORD, FIXTURE_PNG, startManagerFakeNative } from './manager-fake-native.ts';

const createCalls = fake => fake.calls.filter(call => call.method === 'POST' && call.path === '/v1/accounts');
const loginCalls = fake => fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts'));
const effects = fake => fake.calls.filter(call => call.method !== 'GET');
async function harness(t, { native = {}, env: overrides = {}, ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'onebot-bundled-client-'));
  const fake = await startManagerFakeNative(native);
  const tokenFile = join(root, 'private-native-token');
  writeFileSync(tokenFile, `${FIXTURE_NATIVE_TOKEN}\n`, { mode: 0o600 });
  const env = { WECHAT_URL: fake.url, WECHAT_TOKEN_FILE: tokenFile, WECHAT_ACCOUNT_ID: 'default', ...overrides };
  const runtime = { starts: 0, closes: 0 };
  const settings = { dataRoot: root, bundledNative: true, env, port: 0, host: '127.0.0.1', allowEphemeralPorts: true,
    bootstrapToken: FIXTURE_BOOTSTRAP, monitorIntervalMs: 60000,
    startGateway: async () => { runtime.starts++; return { close: async () => { runtime.closes++; }, inspect: () => ({}) }; }, ...options };
  let manager = await startManager(settings), base = `http://127.0.0.1:${manager.address().port}`, cookie, csrf;
  async function call(path, { method = 'GET', data, authenticated = true, csrfToken = csrf, origin = base, headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, { method, redirect: 'manual',
      headers: { ...(cookie && authenticated ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}),
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data) });
    const bytes = Buffer.from(await response.arrayBuffer());
    let value; try { value = JSON.parse(bytes); } catch { value = null; }
    return { status: response.status, value, response, bytes };
  }
  async function auth(restart = false) {
    const result = await call(restart ? '/api/session/login' : '/api/session/bootstrap', { method: 'POST', authenticated: false,
      data: { ...(restart ? {} : { bootstrapToken: FIXTURE_BOOTSTRAP }), password: FIXTURE_PASSWORD } });
    assert.equal(result.status, 200, JSON.stringify(result.value));
    assert.equal(result.value.managed, settings.bundledNative, 'bootstrap and login must identify the exact mode before any page reload');
    cookie = result.response.headers.get('set-cookie').split(';')[0]; csrf = result.value.csrfToken;
  }
  t.after(async () => { await manager.close(); await fake.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, fake, env, runtime, call, auth, tokenFile,
    start: () => call('/api/client/login', { method: 'POST', data: {} }),
    refresh: () => call('/api/client/refresh', { method: 'POST', data: {} }),
    async restart() { await manager.close(); manager = await startManager(settings); base = `http://127.0.0.1:${manager.address().port}`; cookie = null; csrf = null; await auth(true); } };
}

test('bundled authenticated no-config setup creates only default, resumes QR after restart and never replaces phone approval', async t => {
  const h = await harness(t);
  assert.equal((await h.call('/api/session')).value.managed, true);
  assert.equal((await h.call('/api/client')).status, 401);
  await h.auth();
  assert.equal((await h.call('/api/status')).value.setup.phase, 'wechat-login');
  for (let i = 0; i < 3; i++) {
    const current = await h.call('/api/client');
    assert.deepEqual(current.value, { managed: true, state: 'setup', account: null, login: null, code: null, canStart: true });
    assert.equal(current.response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(effects(h.fake).length, 0);
  const started = await h.start();
  assert.equal(started.status, 200); assert.equal(started.value.state, 'awaiting_scan');
  assert.equal(started.value.account.id, 'default'); assert.equal(started.value.canStart, false);
  assert.equal(h.fake.accounts.size, 2); // Existing unrelated accounts are never selected or changed.
  assert.deepEqual(createCalls(h.fake).map(call => call.body), [{ id: 'default', alias: 'default' }]);
  assert.equal(loginCalls(h.fake).length, 1);
  assert.match(loginCalls(h.fake)[0].key, /^managed-[a-f0-9-]{36}$/);
  assert.deepEqual(loginCalls(h.fake)[0].body, { strategy: 'auto', qrRefresh: { mode: 'auto', maxRefreshes: 3 },
    allowQr: true, forceQr: false, timeoutSeconds: 180, computerName: 'WeChat Gateway' });
  const attemptId = started.value.login.attempt.id;
  assert.equal(started.value.login.intent.accountId, 'default');
  assert.equal((await h.call('/api/accounts')).value.items.length, 1);
  const png = await h.call(`/api/login/qr?attemptId=${encodeURIComponent(attemptId)}&generation=1`);
  assert.equal(png.status, 200); assert.deepEqual(png.bytes, FIXTURE_PNG);
  await h.restart();
  assert.equal((await h.call('/api/client')).value.login.attempt.id, attemptId);
  assert.equal((await h.start()).value.login.attempt.id, attemptId);
  h.fake.update(attemptId, 'awaiting_approval', { qrGeneration: 1, qrAvailable: true, expiresAt: 1 });
  const approval = (await h.call('/api/client')).value;
  assert.equal(approval.state, 'awaiting_approval'); assert.equal(approval.login.canRefresh, false);
  assert.equal((await h.start()).value.state, 'awaiting_approval');
  assert.equal((await h.call('/api/login/refresh', { method: 'POST', data: { requestId: 'replacement-must-not-happen', attemptId, generation: 1 } })).status, 409);
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 1); assert.equal(h.runtime.starts, 0);
  assert.equal(statSync(join(h.root, 'manager/login.json')).mode & 0o777, 0o600);
});

test('bundled login unknown acceptance persists and no POST, poll, or restart blindly resubmits', async t => {
  const h = await harness(t, { native: { account: false, dropLogin: true } }); await h.auth();
  assert.equal((await h.start()).value.state, 'unknown_acceptance');
  const receipt = JSON.parse(readFileSync(join(h.root, 'manager/login.json')));
  assert.equal(receipt.receipts[0].unknownAcceptance, true);
  assert.equal(loginCalls(h.fake)[0].key, receipt.active);
  h.fake.state.dropLogin = false;
  for (let i = 0; i < 3; i++) assert.equal((await h.call('/api/client')).value.state, 'unknown_acceptance');
  assert.equal((await h.start()).value.canStart, false);
  await h.restart();
  assert.equal((await h.start()).value.state, 'unknown_acceptance');
  assert.equal((await h.call('/api/login/start', { method: 'POST', data: { requestId: receipt.active, strategy: 'auto' } })).status, 409);
  assert.equal(loginCalls(h.fake).length, 1); assert.equal(createCalls(h.fake).length, 1); assert.equal(h.runtime.starts, 0);
});

test('bundled fixed-account lost create response reconciles by GET, never duplicates creation', async t => {
  const h = await harness(t, { native: { account: false, dropCreate: true } }); await h.auth();
  const first = await h.start();
  assert.equal(first.value.state, 'login_required'); assert.equal(first.value.canStart, true);
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 0);
  await h.restart();
  assert.equal((await h.call('/api/client')).value.account.id, 'default');
  assert.equal((await h.start()).value.state, 'awaiting_scan');
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 1);
  assert.equal(JSON.parse(readFileSync(join(h.root, 'manager/login.json'))).managedAccount.unknownAcceptance, false);
});

test('bundled uncommitted ambiguous create is durably fenced across restart and keeps exact identity', async t => {
  const h = await harness(t, { native: { account: false, dropCreateBefore: true } }); await h.auth();
  const first = await h.start(); assert.equal(first.value.state, 'unknown_acceptance'); assert.equal(first.value.account, null);
  const saved = JSON.parse(readFileSync(join(h.root, 'manager/login.json'))).managedAccount;
  assert.equal(saved.id, 'default'); assert.equal(saved.submitted, true); assert.equal(saved.unknownAcceptance, true);
  h.fake.state.dropCreateBefore = false;
  await h.restart();
  for (let i = 0; i < 3; i++) {
    assert.equal((await h.call('/api/client')).value.state, 'unknown_acceptance');
    assert.equal((await h.start()).value.state, 'unknown_acceptance');
  }
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 0); assert.equal(h.fake.accounts.size, 0);
  h.fake.accounts.set('default', { id: 'default', alias: 'default', authenticated: false, connection: 'disconnected', ownUsername: null });
  assert.equal((await h.call('/api/client')).value.state, 'login_required');
  assert.equal((await h.start()).value.state, 'awaiting_scan');
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 1);
});

test('bundled native authority/policy are immutable, legacy mutation routes disabled, redaction and CSRF remain enforced', async t => {
  const h = await harness(t); await h.auth();
  assert.equal((await h.call('/api/client/login', { method: 'POST', data: {}, csrfToken: 'wrong' })).status, 403);
  assert.equal((await h.call('/api/client/login', { method: 'POST', data: {}, authenticated: false })).status, 401);
  assert.equal((await h.call('/api/client/login', { method: 'POST', data: {}, origin: 'http://untrusted.invalid' })).status, 403);
  assert.equal((await h.call('/api/client/login', { method: 'POST', data: { accountId: 'other', profilePath: '/forbidden' } })).status, 400);
  assert.equal((await h.call('/api/client/login', { method: 'POST', data: { strategy: 'saved-device' } })).status, 400);
  const initial = (await h.call('/api/config')).value;
  assert.equal(initial.managed, true); assert.ok(initial.lockedFields.includes('native'));
  for (const [field, value] of [['url', 'http://127.0.0.1:1/'], ['token', 'replacement-native-secret-only'], ['accountId', 'other'],
    ['requestTimeoutMs', 9999], ['sendTimeoutMs', 9999], ['login', { ...initial.config.native.login, computerName: 'tampered' }]]) {
    const config = structuredClone(initial.config); config.native[field] = value;
    const rejected = await h.call('/api/config', { method: 'PUT', data: { revision: initial.revision, config, apply: false } });
    assert.ok([400, 409].includes(rejected.status), JSON.stringify(rejected.value));
  }
  for (const [path, data] of [['/api/accounts', { alias: 'tampered' }], ['/api/login/start', { requestId: 'tampered-request-only', strategy: 'qr' }]]) {
    const denied = await h.call(path, { method: 'POST', data }); assert.equal(denied.status, 409); assert.equal(denied.value.error.code, 'managed_client_only');
  }
  assert.equal((await h.call('/api/native/test', { method: 'POST', data: { url: h.fake.url, token: FIXTURE_NATIVE_TOKEN } })).status, 400);
  const config = structuredClone(initial.config); delete config.native; config.gateway.autoStart = false;
  const saved = await h.call('/api/config', { method: 'PUT', data: { revision: initial.revision, config, apply: false } });
  assert.equal(saved.status, 200, JSON.stringify(saved.value));
  const persisted = readFileSync(join(h.root, 'manager/settings.json'), 'utf8');
  assert.ok(!persisted.includes(FIXTURE_NATIVE_TOKEN)); assert.ok(!persisted.includes(h.fake.url)); assert.ok(!persisted.includes(h.tokenFile));
  for (const path of ['/api/config', '/api/status', '/api/logs', '/api/client', '/api/accounts']) {
    const result = await h.call(path); assert.equal(result.status, 200);
    for (const secret of [FIXTURE_NATIVE_TOKEN, FIXTURE_PASSWORD, h.tokenFile, '/synthetic-private-never-forward']) assert.ok(!result.bytes.includes(Buffer.from(secret)), path);
  }
  assert.equal(effects(h.fake).length, 0);
  await h.restart();
  assert.equal((await h.call('/api/config')).value.config.native.accountId, 'default');
});

test('bundled terminal/expiry/failure states are honest and only explicit fenced refresh makes a replacement', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const first = (await h.start()).value.login.attempt;
  for (const state of ['expired', 'rejected', 'failed', 'needs_login', 'future_native_state', 'cancelled']) {
    h.fake.update(first.id, state, state === 'failed' ? { code: 'login_failed' } : {});
    const current = (await h.call('/api/client')).value;
    assert.equal(current.state, state === 'needs_login' ? 'login_required' : state === 'future_native_state' ? 'unsupported' : state);
    assert.equal(current.canStart, false); assert.equal((await h.start()).value.canStart, false);
  }
  h.fake.update(first.id, 'expired', { qrGeneration: 1, qrAvailable: false, expiresAt: 1 });
  const replacement = await h.call('/api/login/refresh', { method: 'POST', data: { requestId: 'explicit-bundled-refresh-only', attemptId: first.id, generation: 1 } });
  assert.equal(replacement.status, 200); assert.notEqual(replacement.value.attempt.id, first.id);
  assert.equal((await h.call('/api/client')).value.login.attempt.id, replacement.value.attempt.id);
  h.fake.update(replacement.value.attempt.id, 'awaiting_scan', { qrGeneration: 1, qrAvailable: true, expiresAt: 1 });
  assert.equal((await h.call('/api/client')).value.state, 'expired');
  assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
});

test('bundled online and gateway gates require fresh authenticated identity and reject backend/deleted-account rebinding', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const attempt = (await h.start()).value.login.attempt;
  h.fake.update(attempt.id, 'succeeded', {});
  h.fake.accounts.get('default').connection = 'disconnected';
  assert.equal((await h.call('/api/client')).value.state, 'login_required');
  assert.equal((await h.call('/api/gateway/start', { method: 'POST', data: {} })).value.state, 'blocked'); assert.equal(h.runtime.starts, 0);
  h.fake.accounts.get('default').connection = 'online';
  assert.equal((await h.call('/api/client')).value.state, 'online');
  assert.equal((await h.call('/api/gateway/start', { method: 'POST', data: {} })).value.state, 'running'); assert.equal(h.runtime.starts, 1);
  h.fake.state.serverId = 'different-synthetic-native';
  const mismatch = (await h.call('/api/client')).value;
  assert.equal(mismatch.state, 'unavailable'); assert.equal(mismatch.code, 'backend_identity_mismatch');
  const blocked = await h.call('/api/gateway/start', { method: 'POST', data: {} });
  assert.equal(blocked.value.state, 'blocked'); assert.equal(h.runtime.starts, 1);
  h.fake.state.serverId = 'synthetic-manager-server'; h.fake.accounts.delete('default');
  assert.equal((await h.start()).value.state, 'failed');
  assert.equal(createCalls(h.fake).length, 1); assert.equal(loginCalls(h.fake).length, 1);
});

test('bundled lost authentication after success stays read-only until explicit fenced refresh restores a QR', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const original = (await h.start()).value.login.attempt;
  h.fake.update(original.id, 'succeeded', {});
  assert.equal((await h.call('/api/client')).value.state, 'online');
  const account = h.fake.accounts.get('default');
  account.authenticated = false; account.connection = 'disconnected';
  const before = effects(h.fake).length;
  for (let i = 0; i < 3; i++) {
    const current = (await h.call('/api/client')).value;
    assert.equal(current.state, 'login_required'); assert.equal(current.canStart, false);
    assert.equal(current.login.attempt.id, original.id);
  }
  assert.equal((await h.start()).value.state, 'login_required');
  assert.equal(effects(h.fake).length, before, 'polling and ensure must not replay a settled login');
  const replacement = await h.refresh();
  assert.equal(replacement.status, 200, JSON.stringify(replacement.value));
  assert.equal(replacement.value.state, 'awaiting_scan');
  assert.notEqual(replacement.value.login.attempt.id, original.id);
  assert.equal(replacement.value.login.attempt.qrAvailable, true);
  assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
  const after = effects(h.fake).length;
  assert.equal((await h.refresh()).value.login.attempt.id, replacement.value.login.attempt.id);
  assert.equal(effects(h.fake).length, after, 'duplicate explicit refresh must reuse the new challenge');
});

test('bundled permission/unavailable/known-rejection states do not leak or retry and standalone API stays available', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  h.fake.state.forbidden = true;
  const forbidden = (await h.start()).value;
  assert.equal(forbidden.state, 'unavailable'); assert.equal(forbidden.code, 'forbidden'); assert.equal(effects(h.fake).length, 0);
  h.fake.state.forbidden = false; h.fake.state.forbiddenLogin = true;
  const rejected = (await h.start()).value;
  assert.equal(rejected.state, 'failed'); assert.equal(rejected.code, 'forbidden'); assert.equal(rejected.canStart, false);
  h.fake.state.forbiddenLogin = false;
  assert.equal((await h.start()).value.state, 'failed'); assert.equal(loginCalls(h.fake).length, 1);
  h.fake.state.statusFailures = true;
  assert.equal((await h.call('/api/client')).value.state, 'unavailable'); assert.equal((await h.start()).value.state, 'unavailable');
  h.fake.state.statusFailures = false;
  const standalone = await harness(t, { bundledNative: false }); await standalone.auth();
  assert.deepEqual((await standalone.call('/api/client')).value, { managed: false });
  assert.equal((await standalone.start()).status, 409);
});

test('bundled ambiguous explicit refresh stays read-only on repeated replacement key and restart', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const first = (await h.start()).value.login.attempt;
  h.fake.state.dropLogin = true;
  const data = { requestId: 'uncertain-bundled-refresh-only', attemptId: first.id, generation: 1 };
  assert.equal((await h.call('/api/login/refresh', { method: 'POST', data })).status, 502);
  assert.equal((await h.call('/api/client')).value.state, 'unknown_acceptance');
  const count = effects(h.fake).length;
  h.fake.state.dropLogin = false;
  assert.equal((await h.call('/api/login/refresh', { method: 'POST', data })).value.intent.unknownAcceptance, true);
  await h.restart();
  assert.equal((await h.call('/api/login/refresh', { method: 'POST', data })).value.intent.unknownAcceptance, true);
  assert.equal((await h.start()).value.state, 'unknown_acceptance');
  assert.equal(effects(h.fake).length, count); assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
});

test('bundled observes existing default without creating, preserves identity, and refuses deleted observed registry rebinding', async t => {
  const h = await harness(t); await h.auth();
  const account = { id: 'default', alias: 'preserved-alias', ownUsername: 'wxid_existing_identity', authenticated: true, connection: 'online' };
  h.fake.accounts.set('default', structuredClone(account));
  const current = (await h.call('/api/client')).value;
  assert.equal(current.state, 'online'); assert.deepEqual(current.account, account);
  assert.equal((await h.start()).value.state, 'online'); assert.equal(effects(h.fake).length, 0);
  h.fake.accounts.get('default').ownUsername = 'wxid_different_identity';
  assert.equal((await h.call('/api/client')).value.code, 'account_identity_mismatch');
  assert.equal((await h.start()).value.code, 'account_identity_mismatch');
  for (const [path, data] of [['/api/account/disconnect', {}], ['/api/account/logout-local', { confirm: true }]]) {
    const denied = await h.call(path, { method: 'POST', data });
    assert.equal(denied.status, 409); assert.equal(denied.value.error.code, 'account_identity_mismatch');
  }
  h.fake.accounts.get('default').ownUsername = account.ownUsername;
  assert.equal(effects(h.fake).length, 0);
  h.fake.accounts.delete('default');
  assert.equal((await h.call('/api/client')).value.state, 'failed'); assert.equal((await h.start()).value.canStart, false);
  assert.equal(effects(h.fake).length, 0);
  h.fake.accounts.set('default', structuredClone(account));
  h.fake.state.serverId = 'unrelated-synthetic-backend';
  assert.equal((await h.call('/api/client')).value.code, 'backend_identity_mismatch');
  assert.equal((await h.call('/api/status')).value.setup.phase, 'wechat-login');
  assert.equal((await h.start()).value.state, 'unavailable'); assert.equal(effects(h.fake).length, 0);
});

test('bundled empty-body refresh owns a durable replacement key, handles no-generation terminal, and dedupes double click/reload', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const original = (await h.start()).value.login;
  h.fake.update(original.attempt.id, 'failed', { code: 'login_failed' });
  assert.equal((await h.call('/api/client')).value.login.attempt.qrGeneration, null);
  const replaced = await h.refresh(); assert.equal(replaced.status, 200, JSON.stringify(replaced.value));
  assert.equal(replaced.value.state, 'awaiting_scan');
  assert.notEqual(replaced.value.login.intent.requestId, original.intent.requestId);
  const marker = JSON.parse(readFileSync(join(h.root, 'manager/login.json'))).managedRefresh;
  assert.equal(marker.requestId, replaced.value.login.intent.requestId); assert.equal(marker.sourceRequestId, original.intent.requestId);
  const count = effects(h.fake).length;
  for (let i = 0; i < 2; i++) assert.equal((await h.refresh()).value.login.attempt.id, replaced.value.login.attempt.id);
  await h.restart();
  assert.equal((await h.refresh()).value.login.attempt.id, replaced.value.login.attempt.id);
  assert.equal(effects(h.fake).length, count); assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
  const next = replaced.value.login.attempt.id;
  h.fake.update(next, 'expired', {});
  assert.notEqual((await h.refresh()).value.login.attempt.id, next);
  assert.equal(loginCalls(h.fake).length, 3);
});

test('bundled empty-body refresh recovers proven nonaccepted login with a fresh persisted key and no advanced input', async t => {
  const h = await harness(t, { native: { account: false, forbiddenLogin: true } }); await h.auth();
  const initial = (await h.start()).value;
  assert.equal(initial.state, 'failed'); assert.equal(initial.login.attempt, null); assert.equal(initial.login.intent.unknownAcceptance, false);
  assert.equal((await h.call('/api/client/refresh', { method: 'POST', data: {}, csrfToken: 'wrong' })).status, 403);
  assert.equal((await h.call('/api/client/refresh', { method: 'POST', data: { requestId: initial.login.intent.requestId } })).status, 400);
  h.fake.state.forbiddenLogin = false;
  const retry = await h.refresh(); assert.equal(retry.status, 200, JSON.stringify(retry.value)); assert.equal(retry.value.state, 'awaiting_scan');
  assert.notEqual(retry.value.login.intent.requestId, initial.login.intent.requestId);
  assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
  assert.equal((await h.refresh()).value.login.attempt.id, retry.value.login.attempt.id);
  h.fake.update(retry.value.login.attempt.id, 'failed', {}); h.fake.state.forbiddenLogin = true;
  assert.equal((await h.refresh()).value.state, 'failed');
  h.fake.state.forbiddenLogin = false;
  const recovered = await h.refresh(); assert.equal(recovered.status, 200); assert.equal(recovered.value.state, 'awaiting_scan');
  assert.equal(loginCalls(h.fake).length, 4);
});

test('bundled empty-body refresh never replaces approval/authenticating/starting or replays unknown acceptance', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const attempt = (await h.start()).value.login.attempt;
  for (const state of ['awaiting_approval', 'authenticating', 'starting', 'resuming']) {
    h.fake.update(attempt.id, state, {});
    assert.equal((await h.refresh()).status, 409, state);
    assert.equal((await h.start()).value.canStart, false);
  }
  assert.equal(loginCalls(h.fake).length, 1); assert.equal(effects(h.fake).length, 2);
  h.fake.update(attempt.id, 'expired', {}); h.fake.state.dropLogin = true;
  const unknown = await h.refresh(); assert.equal(unknown.status, 200); assert.equal(unknown.value.state, 'unknown_acceptance');
  const count = effects(h.fake).length; h.fake.state.dropLogin = false;
  await h.restart();
  assert.equal((await h.refresh()).value.state, 'unknown_acceptance');
  assert.equal((await h.call('/api/client')).value.state, 'unknown_acceptance');
  assert.equal(effects(h.fake).length, count); assert.equal(loginCalls(h.fake).length, 2);
});

test('bundled uncertain refresh cancellation reconciles the same persisted replacement without a second cancellation', async t => {
  const h = await harness(t, { native: { account: false } }); await h.auth();
  const original = (await h.start()).value.login;
  h.fake.state.dropCancel = true;
  const interrupted = await h.refresh(); assert.equal(interrupted.status, 200); assert.equal(interrupted.value.state, 'cancelled');
  const marker = JSON.parse(readFileSync(join(h.root, 'manager/login.json'))).managedRefresh;
  assert.equal(marker.sourceRequestId, original.intent.requestId);
  assert.equal(loginCalls(h.fake).length, 1);
  h.fake.state.dropCancel = false;
  await h.restart();
  const resumed = await h.refresh(); assert.equal(resumed.status, 200); assert.equal(resumed.value.state, 'awaiting_scan');
  assert.equal(resumed.value.login.intent.requestId, marker.requestId);
  assert.equal(h.fake.calls.filter(call => call.method === 'DELETE').length, 1);
  assert.equal(loginCalls(h.fake).length, 2); assert.equal(createCalls(h.fake).length, 1);
});
