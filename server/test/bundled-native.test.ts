import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, statSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startBundledNative } from '../src/runtime/bundled-native.ts';

async function options(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bundled-supervisor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolveClose => reservation.close(resolveClose));
  return { dataRoot: root, binary: process.execPath, prefixArgs: [resolve('test/bundled-native-fixture.ts')], port,
    startupMs: 5000, stopMs: 1000, env: { PATH: process.env.PATH, WECHAT_TOKEN: 'must-not-be-inherited', AGENT_WECHAT_DATA_DIR: '/must-not-be-used' }, ...extra };
}

test('bundled supervisor provisions private internal config, isolates child env and persists token across restart', async t => {
  const opts = await options(t); const fatal = [], logs = [];
  const child = await startBundledNative({ ...opts, onFatal: code => fatal.push(code), log: code => logs.push(code) });
  t.after(() => child.close()); await child.ready;
  assert.equal(child.env.WECHAT_ACCOUNT_ID, 'default');
  assert.equal(child.env.WECHAT_URL, `http://127.0.0.1:${opts.port}`);
  assert.equal(Object.hasOwn(child.env, 'WECHAT_TOKEN'), false);
  const token = readFileSync(child.env.WECHAT_TOKEN_FILE, 'utf8'); assert.match(token, /^[a-f0-9]{64}\n$/);
  const config = readFileSync(join(opts.dataRoot, 'native/server.toml'), 'utf8');
  assert.ok(!config.includes(token.trim()));
  for (const path of ['native', 'native/store', 'native/scratch']) assert.equal(statSync(join(opts.dataRoot, path)).mode & 0o777, 0o700);
  for (const path of ['native/api-token', 'native/server.toml']) assert.equal(statSync(join(opts.dataRoot, path)).mode & 0o777, 0o600);
  const state = JSON.parse(readFileSync(join(opts.dataRoot, 'native/store/fixture-state.json')));
  assert.equal(state.inheritedNativeToken, false); assert.equal(state.inheritedNativeData, false);
  assert.equal(state.pid, child.inspect().pid);
  await assert.rejects(startBundledNative(opts), { code: 'manager_locked' });
  await child.close(); await child.close(); assert.deepEqual(fatal, []);
  const restarted = await startBundledNative(opts); t.after(() => restarted.close()); await restarted.ready;
  assert.equal(readFileSync(restarted.env.WECHAT_TOKEN_FILE, 'utf8'), token);
  await restarted.close();
  assert.ok(!JSON.stringify(logs).includes(token.trim()));
});

test('bundled missing executable and unexpected exit fail visibly without lock loss or silent child restart', async t => {
  const opts = await options(t); const fatal = [];
  const missing = await startBundledNative({ ...opts, binary: '/not-a-real-wx', onFatal: code => fatal.push(code) });
  t.after(() => missing.close());
  await assert.rejects(missing.ready, { code: 'bundled_native_exited' }); await missing.close();
  assert.deepEqual(fatal, ['bundled_native_exited']);
  let resolveExit;
  const stopped = new Promise(resolveStopped => { resolveExit = resolveStopped; });
  const dies = await startBundledNative({ ...opts, onFatal: code => { fatal.push(code); resolveExit(); } });
  t.after(() => dies.close()); await dies.ready;
  process.kill(dies.inspect().pid, 'SIGKILL'); await stopped;
  assert.equal(dies.inspect().exited, true); await dies.close();
  assert.equal(fatal.at(-1), 'bundled_native_exited');
});

test('bundled identity mismatch and signal shutdown never start login or retry a process', async t => {
  const opts = await options(t);
  const wrong = await startBundledNative({ ...opts, prefixArgs: [...opts.prefixArgs, '--wrong-identity'] });
  t.after(() => wrong.close());
  await assert.rejects(wrong.ready, { code: 'bundled_native_identity_mismatch' }); await wrong.close();
  const controller = new AbortController();
  const child = await startBundledNative({ ...opts, signal: controller.signal }); t.after(() => child.close()); await child.ready;
  controller.abort(); await child.close(); assert.equal(child.inspect().exited, true);
  await assert.rejects(startBundledNative({ ...opts, signal: controller.signal }), { code: 'aborted' });
});

test('bundled readiness is bounded and a changed persistent native identity is never adopted', async t => {
  const opts = await options(t);
  const unavailable = await startBundledNative({ ...opts, startupMs: 300, prefixArgs: [...opts.prefixArgs, '--unavailable'] });
  t.after(() => unavailable.close());
  await assert.rejects(unavailable.ready, { code: 'bundled_native_start_timeout' }); await unavailable.close();
  const original = await startBundledNative(opts); t.after(() => original.close()); await original.ready; await original.close();
  const bindingPath = join(opts.dataRoot, 'native/supervisor-binding.json');
  writeFileSync(bindingPath, JSON.stringify({ version: 1, serverId: 'another-native-store' }));
  const changed = await startBundledNative(opts); t.after(() => changed.close());
  await assert.rejects(changed.ready, { code: 'bundled_native_identity_mismatch' }); await changed.close();
  assert.equal(JSON.parse(readFileSync(bindingPath)).serverId, 'another-native-store');
});

test('bundled shutdown is bounded for a stuck child; unsafe token permissions fail closed', async t => {
  const logs = []; const opts = await options(t);
  const child = await startBundledNative({ ...opts, stopMs: 50, prefixArgs: [...opts.prefixArgs, '--ignore-term'], log: code => logs.push(code) });
  t.after(() => child.close()); await child.ready; await child.close();
  assert.equal(child.inspect().exited, true); assert.ok(logs.includes('bundled_native_shutdown_timeout'));
  const path = join(opts.dataRoot, 'native/api-token'); chmodSync(path, 0o644);
  await assert.rejects(startBundledNative(opts), { code: 'unsafe_storage' });
  assert.equal(statSync(path).mode & 0o777, 0o644);
  chmodSync(path, 0o600);
  const restored = await startBundledNative(opts); t.after(() => restored.close()); await restored.ready; await restored.close();
});
