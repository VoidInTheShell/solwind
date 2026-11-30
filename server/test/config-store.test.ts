import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigStore, ConfigError } from '../src/config/store.ts';
import type { GatewayConfig } from '../src/contract/config.ts';

function withTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'solwind-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('ConfigStore resolves schema defaults, 0=follow/auto limits, automatic publicBaseUrl and fresh start', (t) => {
  const dir = withTempDir(t);
  // Prototype legacy settings.json in manager/ must NOT be imported (fresh start).
  const store = new ConfigStore({
    dataDir: dir,
    derivePublicBaseUrl: () => 'http://127.0.0.1:5180/media/',
  });

  const snap = store.snapshot();
  assert.equal(snap.revision, 0);
  assert.equal(snap.effectiveRevision, 0);
  assert.deepEqual(snap.restartRequired, []);
  assert.deepEqual(snap.applyErrors, []);

  // Defaults from schema + sign-off §5, §6, §7
  assert.equal(snap.values['media.upload.maxBytes'], 0);
  assert.equal(snap.values['idMapping.messageRetentionDays'], 30);
  assert.equal(snap.values['upstream.login.timeoutSeconds'], 300);
  assert.equal(snap.values['media.proxy.tokenTtlSeconds'], 3600);
  assert.equal(snap.values['media.proxy.singleUse'], false);
  assert.equal(snap.values['media.proxy.publicBaseUrl'], 'http://127.0.0.1:5180/media/');
  assert.deepEqual(snap.automatic['media.proxy.publicBaseUrl'], { value: 'http://127.0.0.1:5180/media/' });

  // Secrets only echoed as { configured }
  assert.deepEqual(snap.values['upstream.tokenFile'], { configured: false });
  assert.deepEqual(snap.values['idMapping.salt'], { configured: false });
  assert.deepEqual(snap.values['manager.password'], { configured: false });
  assert.equal(snap.values['manager.bootstrapTokenFile'], '');

  const tree = store.configTree();
  assert.equal(tree.media.upload.maxBytes, 0);
  assert.equal(tree.endpoints.length, 0);
  assert.equal(tree.preferences.logs.levels.length, 3);
});

test('ConfigStore persists atomically, validates types/enums/ranges, retains secrets, and reports hot vs restart', async (t) => {
  const dir = withTempDir(t);
  let appliedConfigs: GatewayConfig[] = [];
  let savedPwd = '';

  const store = new ConfigStore({
    dataDir: dir,
    derivePublicBaseUrl: () => 'http://127.0.0.1:5180/media/',
    isPasswordConfigured: () => Boolean(savedPwd),
    onPasswordChange: (pwd) => { savedPwd = pwd; },
    onApply: async (cfg) => { appliedConfigs.push(cfg); },
  });

  // Invalid revision -> 409
  await assert.rejects(
    () => store.patchGlobal(99, { 'upstream.requestTimeoutMs': 5000 }),
    (err: unknown) => err instanceof ConfigError && err.status === 409 && err.code === 'revision_conflict',
  );

  // Out-of-range int -> 400
  await assert.rejects(
    () => store.patchGlobal(0, { 'upstream.login.timeoutSeconds': 5 }),
    (err: unknown) => err instanceof ConfigError && err.status === 400 && Boolean(err.fields?.['upstream.login.timeoutSeconds']),
  );

  // Invalid enum -> 400
  await assert.rejects(
    () => store.patchGlobal(0, { 'manager.logLevel': 'trace' as 'info' }),
    (err: unknown) => err instanceof ConfigError && err.status === 400,
  );

  // Readonly key -> 400
  await assert.rejects(
    () => store.patchGlobal(0, { 'reliability.uncertainSendRetcode': 1500 }),
    (err: unknown) => err instanceof ConfigError && err.status === 400 && err.code === 'readonly_field',
  );

  // Hot-only patch + apply advances effectiveRevision
  const afterHot = await store.patchGlobal(0, {
    'upstream.requestTimeoutMs': 15000,
    'upstream.tokenFile': '/srv/solwind/fixture-token',
    'manager.password': 'Synthetic-Admin-Password-12!',
    'media.proxy.publicBaseUrl': 'https://bot.example.com/media/',
  });
  assert.equal(afterHot.revision, 1);
  assert.equal(afterHot.effectiveRevision, 0);
  // upstream.tokenFile is restart-scoped! Let's verify restartRequired includes it:
  assert.deepEqual(afterHot.restartRequired, ['upstream.tokenFile']);
  assert.deepEqual(afterHot.values['upstream.tokenFile'], { configured: true });
  assert.deepEqual(afterHot.values['manager.password'], { configured: true });
  assert.equal(afterHot.values['media.proxy.publicBaseUrl'], 'https://bot.example.com/media/');

  // File permissions are 0600 and plaintext password is NEVER stored in config.json
  const rawDisk = readFileSync(join(dir, 'config.json'), 'utf8');
  assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o600);
  assert.ok(!rawDisk.includes('Synthetic-Admin-Password-12!'));

  // Empty secret string retains existing secret; resetting publicBaseUrl to derived returns to automatic mode
  const afterRetain = await store.patchGlobal(1, {
    'upstream.tokenFile': '',
    'media.proxy.publicBaseUrl': 'http://127.0.0.1:5180/media/',
  });
  assert.equal(afterRetain.revision, 2);
  assert.deepEqual(afterRetain.values['upstream.tokenFile'], { configured: true });
  assert.equal(store.getGlobal('upstream.tokenFile'), '/srv/solwind/fixture-token');
  assert.ok(!JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).global['media.proxy.publicBaseUrl']);

  // Apply when restartRequired is non-empty runs hot apply but does NOT advance effectiveRevision
  const appliedWithPendingRestart = await store.apply();
  assert.equal(appliedConfigs.length, 1);
  assert.equal(appliedWithPendingRestart.effectiveRevision, 0);
  assert.deepEqual(appliedWithPendingRestart.restartRequired, ['upstream.tokenFile']);

  // Reloading from disk simulates process restart: restartRequired clears and hot patch + apply advances effectiveRevision
  const reloaded = new ConfigStore({
    dataDir: dir,
    derivePublicBaseUrl: () => 'http://127.0.0.1:5180/media/',
  });
  assert.equal(reloaded.revision, 2);
  assert.equal(reloaded.effectiveRevision, 2);
  assert.deepEqual(reloaded.snapshot().restartRequired, []);
  await reloaded.patchGlobal(2, { 'manager.logLevel': 'debug' });
  const hotApplied = await reloaded.apply();
  assert.equal(hotApplied.revision, 3);
  assert.equal(hotApplied.effectiveRevision, 3);
  assert.deepEqual(hotApplied.restartRequired, []);
});

test('ConfigStore endpoint CRUD validates outbox/payload/connection defaults, secret retention, and port collisions', async (t) => {
  const dir = withTempDir(t);
  const store = new ConfigStore({ dataDir: dir });

  const created = await store.createEndpoint({
    'endpoints[].name': 'MaiBot',
    'endpoints[].type': 'wsServer',
    'endpoints[].host': '127.0.0.1',
    'endpoints[].port': 3101,
    'endpoints[].accessToken': 'synthetic-ep-token-1234',
  });
  assert.equal(created.flat['endpoints[].id'], 'ep-maibot');
  assert.equal(created.flat['endpoints[].outbox.maxMB'], 1024);
  assert.equal(created.flat['endpoints[].outbox.onFull'], 'drop_oldest');
  assert.equal(created.flat['endpoints[].outbox.whileDisabled'], 'skip');
  assert.equal(created.flat['endpoints[].maxPayloadBytes'], 0);
  assert.equal(created.flat['endpoints[].maxConnections'], 32);
  assert.equal(created.flat['endpoints[].policy.rateLimit.onExceed'], 'queue');
  assert.equal(created.flat['endpoints[].policy.inbound.messageTypes'].length, 22);

  const pub = store.publicEndpointValues(created.flat);
  assert.deepEqual(pub['endpoints[].accessToken'], { configured: true });
  assert.deepEqual(pub['endpoints[].post.secret'], { configured: false });

  // Port collision with manager.port (5180) or existing endpoint (3101) -> 400
  await assert.rejects(
    () => store.createEndpoint({ 'endpoints[].name': 'ConflictMgr', 'endpoints[].type': 'httpServer', 'endpoints[].port': 5180 }),
    (err: unknown) => err instanceof ConfigError && err.status === 400,
  );
  await assert.rejects(
    () => store.createEndpoint({ 'endpoints[].name': 'ConflictEp', 'endpoints[].type': 'httpServer', 'endpoints[].port': 3101 }),
    (err: unknown) => err instanceof ConfigError && err.status === 400,
  );

  // Patching a restart-scoped field reports restartRequired while retaining empty secret
  const patched = await store.patchEndpoint('ep-maibot', store.revision, {
    'endpoints[].port': 3102,
    'endpoints[].accessToken': '',
  });
  assert.deepEqual(patched.restartRequired, ['endpoints[].port']);
  assert.equal(patched.flat['endpoints[].accessToken'], 'synthetic-ep-token-1234');

  // Deleting endpoint works without confirm flag
  await store.deleteEndpoint('ep-maibot', store.revision);
  assert.equal(store.getEndpoints().length, 0);

  // Corrupt config file fails closed with 503
  writeFileSync(join(dir, 'config.json'), '{bad json', { mode: 0o600 });
  assert.throws(
    () => new ConfigStore({ dataDir: dir }),
    (err: unknown) => err instanceof ConfigError && err.status === 503,
  );
});

test('hot apply retains boot-time values for restart settings across all endpoints', async t => {
  const configs: GatewayConfig[] = [];
  const store = new ConfigStore({ dataDir: withTempDir(t), onApply: async c => { configs.push(c); } });
  await store.createEndpoint({ 'endpoints[].id': 'fixture_restart' });
  const bootPort = store.getEndpoint('fixture_restart')!['endpoints[].port'];
  await store.patchEndpoint('fixture_restart', store.revision, { 'endpoints[].port': bootPort + 1 });
  assert.equal(configs.at(-1)!.endpoints[0].port, bootPort);
  await store.patchGlobal(store.revision, { 'manager.port': 5181, 'media.upload.maxBytes': 2 ** 40 });
  const snapshot = await store.apply();
  assert.equal(configs.at(-1)!.manager.port, 5180);
  assert.equal(configs.at(-1)!.media.upload.maxBytes, 2 ** 40);
  assert.ok(snapshot.effectiveRevision < snapshot.revision);
});
