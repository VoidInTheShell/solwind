import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createDefaultSettings, validateSettings, settingsToGateway, validateNetworks } from '../src/config/legacy.ts';

const TOKEN = 'independent-fixture-token';
const listener = (id = 'http', patch = {}) => ({ id, name: id, accessToken: TOKEN, port: 5700, ...patch });

test('settings defaults support unconfigured setup, map all gateway knobs without mutating inputs', () => {
  const settings = createDefaultSettings({ dataRoot: '/tmp/settings-owned' });
  assert.equal(settings.gateway.databasePath, '/tmp/settings-owned/data/gateway.sqlite');
  assert.deepEqual(settings.onebot.networks, { httpServers: [], httpClients: [], wsServers: [], wsClients: [] });
  assert.throws(() => settingsToGateway(settings, { dataRoot: '/tmp/settings-owned' }), { code: 'invalid_settings' });
  settings.native.token = TOKEN; settings.native.accountId = 'opaque-account';
  settings.gateway.statusIntervalMs = 1234;
  settings.onebot.networks.httpServers.push(listener());
  const copy = structuredClone(settings);
  const mapped = settingsToGateway(settings, { dataRoot: '/tmp/settings-owned' });
  assert.equal(mapped.statusIntervalMs, 1234);
  assert.equal(mapped.heartbeatMs, 15000);
  assert.equal(mapped.networks.httpServers[0].maxPayloadBytes, 262144);
  mapped.networks.httpServers[0].name = 'changed';
  assert.deepEqual(settings, copy);
});

test('settings reject unknown phantom controls, unsafe input types and database escape', () => {
  for (const input of [null, [], { version: 2 }, { arbitrary: true }, { native: { insecureTls: true } },
    { onebot: { networks: { httpServers: [listener('http', { reportSelfMessage: true })] } } },
    { gateway: { databasePath: '../escape.sqlite' } }, { gateway: { databasePath: '/etc/passwd' } },
    { native: { accountId: '../bad' } }, { native: { url: null } }, { native: { requestTimeoutMs: '10000' } },
    { gateway: { initialCursor: 1 } }, { onebot: { heartbeatMs: 999 } },
    { system: { host: 'public.invalid' } }, { system: { port: 0 } },
    { system: { logLevel: 'trace' } }, { native: { login: { qrRefreshMode: 'pretend' } } }]) {
    assert.throws(() => validateSettings(input, { dataRoot: '/tmp/settings-owned' }), error =>
      error.code === 'invalid_settings' && error.message === 'Invalid settings' && error.fields.length === 1);
  }
  const accessor = {}; Object.defineProperty(accessor, 'native', { get() { throw new Error('must not execute'); } });
  assert.throws(() => validateSettings(accessor), { code: 'invalid_settings' });
  assert.equal(validateSettings({ system: { port: 0 } }, { allowEphemeralPorts: true }).system.port, 0);
  assert.equal(validateSettings({ gateway: { databasePath: './nested/db.sqlite' } }).gateway.databasePath, resolve('nested/db.sqlite'));
});

test('settings endpoint policy requires literal local plaintext, remote TLS and normalized paths', () => {
  for (const url of ['http://remote.invalid/', 'http://127.1/', 'http://2130706433/', 'http://127.0.0.1/?token=secret',
    'https://user:password@remote.invalid/', 'https://remote.invalid/#fragment', 'http://127.0.0.1/a/../b',
    'http://127.0.0.1/%2e%2e/b', 'http://127.0.0.1/%2fescape', 'http://127.0.0.1/a\\b']) {
    assert.throws(() => validateSettings({ native: { url } }), { code: 'invalid_settings' });
  }
  assert.equal(validateSettings({ native: { url: 'https://remote.invalid/api' } }).native.url, 'https://remote.invalid/api');
  for (const path of ['api', '//api', '/a/../b', '/a?x', '/a#x', '/%2e%2e', '/%2f']) {
    assert.throws(() => validateNetworks({ httpServers: [listener('http', { path })] }), { code: 'invalid_settings' });
  }
  assert.equal(validateNetworks({ httpServers: [listener('http', { path: '/bot/' })] }).httpServers[0].path, '/bot');
});

test('settings validate all network kinds, global identities, collisions and bounded effective fields', () => {
  assert.throws(() => validateNetworks({ httpServers: [listener()], wsServers: [listener('ws')] }), { code: 'invalid_settings' });
  assert.throws(() => validateNetworks({ httpServers: [listener('one')], wsServers: [listener('two', { host: '0.0.0.0' })] }), { code: 'invalid_settings' });
  assert.throws(() => validateNetworks({ httpServers: [listener()], wsClients: [{ id: 'http', url: 'ws://localhost/' }] }), { code: 'invalid_settings' });
  assert.throws(() => validateNetworks({ httpServers: [listener('a', { name: 'same' })], httpClients: [{ id: 'b', name: 'same', url: 'http://localhost/' }] }), { code: 'invalid_settings' });
  for (const patch of [{ accessToken: '' }, { accessToken: 'tiny' }, { id: '../bad' }, { maxPayloadBytes: 262145 },
    { maxPayloadBytes: 1023 }, { messageFormat: 'unknown' }, { enableWebSocket: 'true' }]) {
    assert.throws(() => validateNetworks({ httpServers: [listener('http', patch)] }), { code: 'invalid_settings' });
  }
  for (const entry of [{ id: 'r', url: 'ws://remote.invalid/' }, { id: 'r', url: 'wss://remote.invalid/?secret=value' },
    { id: 'r', url: 'ws://localhost/', reconnectIntervalMs: 999 }, { id: 'r', url: 'ws://localhost/', role: 'Admin' }]) {
    assert.throws(() => validateNetworks({ wsClients: [entry] }), { code: 'invalid_settings' });
  }
  for (const entry of [{ id: 'p', url: 'http://remote.invalid/' }, { id: 'p', url: 'http://localhost/', timeoutMs: 99 },
    { id: 'p', url: 'http://localhost/', maxPayloadBytes: 1024 }, { id: 'p', enabled: false, url: null }]) {
    assert.throws(() => validateNetworks({ httpClients: [entry] }), { code: 'invalid_settings' });
  }
  const networks = validateNetworks({ httpServers: [listener('off', { enabled: false, accessToken: '' })],
    wsServers: [listener('other', { port: 5700, role: 'Event' })],
    httpClients: [{ id: 'post', enabled: false, url: '' }], wsClients: [{ id: 'reverse', enabled: false }] });
  assert.equal(networks.wsServers[0].role, 'Event');
  assert.equal(networks.wsClients[0].url, '');
});

test('settings enforce management bind separation and exact native login bounds', () => {
  assert.throws(() => validateSettings({ onebot: { networks: { httpServers: [listener('h', { port: 5088 })] } } }), { code: 'invalid_settings' });
  assert.throws(() => validateSettings({ native: null }), { code: 'invalid_settings' });
  assert.throws(() => validateNetworks({ httpServers: Array(1) }), { code: 'invalid_settings' });
  assert.equal(validateSettings({ native: { login: { timeoutSeconds: 900, maxRefreshes: 0, computerName: '名'.repeat(33) } } }).native.login.timeoutSeconds, 900);
  for (const login of [{ timeoutSeconds: 901 }, { maxRefreshes: 4 }, { computerName: '名'.repeat(34) }]) {
    assert.throws(() => validateSettings({ native: { login } }), { code: 'invalid_settings' });
  }
});
