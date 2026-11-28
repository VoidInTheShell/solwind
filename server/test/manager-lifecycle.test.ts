import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startManager } from '../src/panel/legacy-server.ts';
import { ManagerStorage } from '../src/runtime/private-files.ts';
import { ManagerSettings } from '../src/config/legacy-settings.ts';
import { ManagerPreferences } from '../src/config/legacy-preferences.ts';
import { defaultPreferences } from '../src/config/legacy-preferences.ts';
import { startManagerFakeNative, FIXTURE_BOOTSTRAP, FIXTURE_PASSWORD, FIXTURE_NATIVE_TOKEN } from './manager-fake-native.ts';

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'manager-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true })); return root;
}
async function apiHarness(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'manager-api-lifecycle-'));
  const manager = await startManager({ dataRoot: root, env: {}, host: '127.0.0.1', port: 0, allowEphemeralPorts: true,
    bootstrapToken: FIXTURE_BOOTSTRAP, ...options });
  t.after(async () => { await manager.close(); rmSync(root, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${manager.address().port}`;
  let cookie, csrf;
  async function api(path, method = 'GET', data) {
    const res = await fetch(`${url}${path}`, { method, headers: { Origin: url,
      ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data) });
    const value = await res.json();
    return { status: res.status, value, res };
  }
  const login = await api('/api/session/bootstrap', 'POST', { bootstrapToken: FIXTURE_BOOTSTRAP, password: FIXTURE_PASSWORD });
  assert.equal(login.status, 200); cookie = login.res.headers.get('set-cookie').split(';')[0]; csrf = login.value.csrfToken;
  return { api, manager, root };
}

test('complete preference fields validate and round-trip independently; arbitrary code/image/url rejected', t => {
  const root = temporary(t), store = new ManagerStorage(root); t.after(() => store.close());
  const prefs = new ManagerPreferences(store), value = defaultPreferences();
  Object.assign(value.appearance, { mode: 'light', accent: '#123456', sidebarStyle: 'accent', density: 'compact', radius: 24,
    scale: 0.9, fontSans: 'serif', fontMono: 'mono', reduceMotion: true, disableMotion: true, highContrast: true,
    background: { type: 'gradient', color: '#abcdef', gradient: 'dusk' }, timeFormat: '12h', pollInterval: 0 });
  value.layout.overviewWidgets.reverse(); value.layout.overviewWidgets[0].visible = false;
  value.layout.navItems[0].visible = false; value.layout.defaultRoute = 'settings';
  Object.assign(value.logs, { levels: ['debug', 'error'], maxLines: 5000, autoScroll: false, wrap: false });
  assert.deepEqual(prefs.save(0, value).preferences, value);
  assert.deepEqual(new ManagerPreferences(store).get().preferences, value);
  for (const mutate of [v => { v.appearance.background.type = 'image'; }, v => { v.appearance.background.url = 'https://invalid.example/image'; },
    v => { v.appearance.accent = 'red;url(javascript:1)'; }, v => { v.layout.navItems.push({ id: 'execute', visible: true }); },
    v => { v.appearance.pollInterval = -1; }, v => { v.logs.levels = ['arbitrary']; }]) {
    const bad = structuredClone(value); mutate(bad); assert.throws(() => prefs.save(1, bad));
  }
  assert.equal(statSync(join(root, 'manager/preferences.json')).mode & 0o777, 0o600);
});

test('all settings groups, per-id secret preservation/optional clear and environment file provenance', t => {
  const root = temporary(t), store = new ManagerStorage(root); t.after(() => store.close());
  const settings = new ManagerSettings(store, { env: {}, allowEphemeralPorts: true });
  const config = settings.effective(), secret = 'synthetic-network-token-42';
  config.native.token = FIXTURE_NATIVE_TOKEN;
  config.native.login = { timeoutSeconds: 900, computerName: 'Synthetic manager', qrRefreshMode: 'manual', maxRefreshes: 0 };
  config.gateway.autoStart = false; config.gateway.statusIntervalMs = 1000; config.gateway.initialCursor = '17';
  config.onebot.heartbeatMs = 1000;
  config.onebot.networks = {
    httpServers: [{ id: 'http-test', name: 'HTTP test', enabled: true, accessToken: secret, messageFormat: 'string', host: '127.0.0.1', port: 0, path: '/onebot', enableWebSocket: true, maxPayloadBytes: 1024 }],
    wsServers: [{ id: 'ws-test', name: 'WS test', enabled: false, accessToken: secret, messageFormat: 'array', host: '::1', port: 0, path: '/socket', role: 'Api', maxPayloadBytes: 2048 }],
    wsClients: [{ id: 'reverse-test', name: 'Reverse test', enabled: false, accessToken: secret, messageFormat: 'string', url: '', role: 'Event', reconnectIntervalMs: 30000, maxPayloadBytes: 4096 }],
    httpClients: [{ id: 'post-test', name: 'POST test', enabled: false, accessToken: secret, messageFormat: 'array', url: '', timeoutMs: 100 }],
  };
  Object.assign(config.system, { logLevel: 'debug', logMaxEntries: 5000 });
  assert.equal(settings.save(0, config), 1);
  const publicConfig = settings.public(null, true, []).config;
  assert.equal(publicConfig.onebot.networks.httpServers[0].accessToken, '');
  publicConfig.onebot.networks.httpServers[0].name = 'Renamed HTTP';
  publicConfig.onebot.networks.wsClients[0].accessToken = null;
  settings.save(1, publicConfig);
  assert.equal(settings.effective().onebot.networks.httpServers[0].accessToken, secret);
  assert.equal(settings.effective().onebot.networks.wsClients[0].accessToken, '');
  const invalid = settings.public(null, true, []).config; invalid.onebot.networks.httpServers[0].accessToken = null;
  assert.throws(() => settings.save(2, invalid), { code: 'required_secret' });
  const external = settings.public(null, true, []).config; external.native.url = 'https://new.invalid/';
  assert.throws(() => settings.save(2, external), { code: 'credential_target_changed' });
  const file = join(root, 'synthetic-env-secret'); writeFileSync(file, `${FIXTURE_NATIVE_TOKEN}\n`, { mode: 0o600 });
  const locked = new ManagerSettings(store, { env: { WECHAT_TOKEN_FILE: file }, allowEphemeralPorts: true });
  assert.equal(locked.public(null, true, []).secretState['native.token'].source, 'environment-file');
  assert.ok(!JSON.stringify(locked.public(null, true, [])).includes(FIXTURE_NATIVE_TOKEN));
  assert.throws(() => new ManagerSettings(store, { env: { WECHAT_TOKEN: FIXTURE_NATIVE_TOKEN, WECHAT_TOKEN_FILE: file }, allowEphemeralPorts: true }), { code: 'invalid_environment' });
  const persisted = JSON.parse(readFileSync(join(root, 'manager/settings.json'))); assert.equal(persisted.revision, 2);
});

test('real gateway startup bind failure remains saved-but-unapplied with manager reachable and no leaked DB owner', async t => {
  const fake = await startManagerFakeNative({ online: true }); t.after(() => fake.close());
  const busy = http.createServer(); busy.listen(0, '127.0.0.1'); await once(busy, 'listening');
  t.after(() => new Promise(resolve => busy.close(resolve)));
  const h = await apiHarness(t);
  const initial = (await h.api('/api/config')).value, config = initial.config;
  Object.assign(config.native, { url: fake.url, token: FIXTURE_NATIVE_TOKEN, accountId: 'fixture-account' });
  config.onebot.networks.httpServers.push({ id: 'busy-http', name: 'Occupied listener', enabled: true, accessToken: 'synthetic-busy-listener-token', messageFormat: 'array', host: '127.0.0.1', port: busy.address().port, path: '/', enableWebSocket: true, maxPayloadBytes: 262144 });
  const applied = await h.api('/api/config', 'PUT', { revision: initial.revision, config, apply: true });
  assert.equal(applied.status, 200); assert.equal(applied.value.saved, true); assert.equal(applied.value.applied, false); assert.ok(applied.value.errors.length);
  assert.equal((await h.api('/api/config')).value.revision, 1);
  assert.equal((await h.api('/api/status')).value.gateway.state, 'error');
  await new Promise(resolve => busy.close(resolve));
  assert.equal((await h.api('/api/config/apply', 'POST', {})).value.applied, true);
  const inspection = (await h.api('/api/status')).value.gateway.inspection;
  assert.equal(inspection.transport.networks[0].id, 'busy-http');
  assert.equal(inspection.transport.networks[0].authenticationConfigured, true);
  assert.equal((await h.api('/api/gateway/stop', 'POST', {})).value.state, 'stopped');
});

test('startup signal cancellation releases manager ownership; repeated close is safe', async t => {
  const root = temporary(t), controller = new AbortController();
  const pending = startManager({ dataRoot: root, host: '127.0.0.1', port: 0, env: {}, allowEphemeralPorts: true, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending);
  const manager = await startManager({ dataRoot: root, host: '127.0.0.1', port: 0, env: {}, allowEphemeralPorts: true });
  await manager.close(); await manager.close();
});

test('successful login autoStart uses read-only reconciliation, never starts early or repeats a saved-only mutation', async t => {
  const fake = await startManagerFakeNative(); t.after(() => fake.close());
  let started, count = 0;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const h = await apiHarness(t, { monitorIntervalMs: 25, startGateway: async () => { count++; started(); return { close: async () => {}, inspect: () => ({ closed: false }) }; } });
  const initial = (await h.api('/api/config')).value, config = initial.config;
  Object.assign(config.native, { url: fake.url, token: FIXTURE_NATIVE_TOKEN, accountId: 'fixture-account' });
  const saved = await h.api('/api/config', 'PUT', { revision: initial.revision, config, apply: false }); assert.equal(saved.value.saved, true);
  const begin = await h.api('/api/login/start', 'POST', { requestId: 'synthetic-autostart-login-001', strategy: 'qr' });
  assert.equal(begin.status, 200); assert.equal(count, 0);
  fake.update(begin.value.attempt.id, 'succeeded', { method: 'approved_login' });
  const timeout = setTimeout(() => started('timeout'), 5000);
  const outcome = await startedPromise; clearTimeout(timeout); assert.notEqual(outcome, 'timeout'); assert.equal(count, 1);
  assert.equal(fake.calls.filter(call => call.method === 'POST' && call.path.endsWith('/login-attempts')).length, 1);
  assert.equal((await h.api('/api/gateway/stop', 'POST', {})).value.state, 'stopped');
});
