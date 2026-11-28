// Run only in an isolated --network none container. Real daemon startup and
// private storage are exercised; no login, account creation, sync or send occurs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const root = mkdtempSync(join(tmpdir(), 'bundled-runtime-'));
const port = 15888, base = `http://127.0.0.1:${port}`;
const bootstrap = 'synthetic-bundled-runtime-bootstrap-only';
const password = 'Synthetic-bundled-runtime-password-42!';
let child, stopping, cookie, csrf;
function launch() {
  let resolveExit;
  const exit = new Promise(resolveExited => { resolveExit = resolveExited; });
  child = spawn(process.execPath, ['scripts/manager.js'], { env: {
    ...process.env, BUNDLED_NATIVE: '1', MANAGER_HOST: '127.0.0.1', MANAGER_PORT: String(port),
    MANAGER_DATA_DIR: root, ONEBOT_DB: join(root, 'gateway.sqlite'), MANAGER_BOOTSTRAP_TOKEN: bootstrap,
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.once('exit', (code, signal) => resolveExit({ code, signal }));
  let output = '', resolveReady;
  const listening = new Promise(resolveListening => { resolveReady = resolveListening; });
  child.stdout.on('data', bytes => { output = (output + bytes).slice(-8192); if (output.includes('management_listening')) resolveReady(); });
  child.stderr.on('data', () => {});
  stopping = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    return exit;
  };
  return { exit, listening };
}
async function ready(run) {
  const timeout = AbortSignal.timeout(45000);
  await Promise.race([run.listening, run.exit.then(() => { throw new Error('Bundled CLI exited before listening'); }), once(timeout, 'abort').then(() => { throw new Error('Bundled CLI readiness timeout'); })]);
  const internalToken = readFileSync(join(root, 'native/api-token'), 'utf8').trim();
  while (!timeout.aborted) {
    try {
      const response = await fetch('http://127.0.0.1:6174/v1/status', { headers: { Authorization: `Bearer ${internalToken}` }, signal: timeout });
      if (response.ok && (await response.json()).state === 'ready') return;
    } catch { /* Readiness only, never login. */ }
    await delay(100, undefined, { signal: timeout });
  }
  throw new Error('Native readiness timeout');
}
async function api(path, { method = 'GET', data, auth = false } = {}) {
  const response = await fetch(base + path, { method, headers: {
    Origin: base, ...(auth ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}),
    ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, body: data === undefined ? undefined : JSON.stringify(data) });
  const value = await response.json();
  return { response, value };
}
try {
  let run = launch(); await ready(run);
  const setup = await api('/api/session/bootstrap', { method: 'POST', data: { bootstrapToken: bootstrap, password } });
  assert.equal(setup.response.status, 200); cookie = setup.response.headers.get('set-cookie').split(';')[0]; csrf = setup.value.csrfToken;
  const client = await api('/api/client', { auth: true });
  assert.equal(client.response.status, 200); assert.equal(client.value.managed, true); assert.equal(client.value.state, 'setup');
  assert.equal(client.value.account, null); assert.equal(client.value.canStart, true);
  const token = readFileSync(join(root, 'native/api-token'), 'utf8');
  assert.match(token, /^[a-f0-9]{64}\n$/);
  assert.ok(!JSON.stringify(client.value).includes(token.trim()));
  const configuration = await api('/api/config', { auth: true }); assert.equal(configuration.value.managed, true);
  assert.equal(configuration.value.config.native.token, '');
  const status = await api('/api/status', { auth: true }); assert.equal(status.value.native.reachable, true);
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal(statSync(join(root, 'native/api-token')).mode & 0o777, 0o600);
  assert.deepEqual(await stopping(), { code: 0, signal: null });
  run = launch(); await ready(run);
  assert.equal(readFileSync(join(root, 'native/api-token'), 'utf8'), token);
  const stale = await api('/api/client', { auth: true }); assert.equal(stale.response.status, 401);
  const login = await api('/api/session/login', { method: 'POST', data: { password } });
  assert.equal(login.response.status, 200); cookie = login.response.headers.get('set-cookie').split(';')[0]; csrf = login.value.csrfToken;
  assert.equal((await api('/api/client', { auth: true })).value.state, 'setup');
  assert.deepEqual(await stopping(), { code: 0, signal: null });
  console.log('Bundled real native + management CLI smoke passed: private auto-start, API identity, no-config setup, restart, admin login; NO real login/send and network disabled.');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL'); await once(child, 'exit').catch(() => {});
  }
  rmSync(root, { recursive: true, force: true });
}
