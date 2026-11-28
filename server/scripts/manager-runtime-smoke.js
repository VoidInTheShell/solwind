// Real management CLI + production bundle smoke; synthetic admin only, no WeChat.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { once } from 'node:events';

const dataRoot = mkdtempSync(join(tmpdir(), 'onebot-manager-smoke-'));
const password = 'Synthetic-Manager-2026!';
const bootstrapToken = 'synthetic-bootstrap-manager-smoke';
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(WECHAT_|ONEBOT_|MANAGER_)/.test(key)));
let child, address, cookie = '', csrf = '';
async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function start() {
  const port = await freePort();
  child = spawn(process.execPath, ['scripts/manager.js'], {
    cwd: resolve('.'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, MANAGER_DATA_DIR: dataRoot, MANAGER_WEB_ROOT: resolve('webui/dist'),
      MANAGER_HOST: '127.0.0.1', MANAGER_PORT: String(port), MANAGER_BOOTSTRAP_TOKEN: bootstrapToken },
  });
  let diagnostics = '';
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-4096); });
  await new Promise((resolve, reject) => {
    let buffer = '';
    const deadline = setTimeout(() => reject(new Error('management CLI startup deadline exceeded')), 15000);
    const exit = () => { clearTimeout(deadline); reject(new Error('management CLI exited before listening')); };
    child.once('error', reject);
    child.once('exit', exit);
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n');
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.code === 'management_listening') {
          clearTimeout(deadline); child.off('exit', exit);
          assert.equal(message.port, port);
          address = `http://127.0.0.1:${port}`;
          resolve();
        }
      }
    });
  });
  assert.ok(!diagnostics.includes(bootstrapToken));
  assert.ok(!diagnostics.includes(password));
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const current = child;
  const exited = once(current, 'exit');
  const deadline = setTimeout(() => current.kill('SIGKILL'), 12000);
  current.kill('SIGTERM');
  const [code, signal] = await exited;
  clearTimeout(deadline);
  assert.equal(signal, null, 'manager must close normally on SIGTERM');
  assert.equal(code, 0);
  child = undefined;
}
async function api(path, { method = 'GET', body, authenticated = true, expected = 200 } = {}) {
  const response = await fetch(`${address}${path}`, {
    method, redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: {
      ...(authenticated && cookie ? { Cookie: cookie } : {}),
      ...(method !== 'GET' ? { Origin: address, 'Content-Type': 'application/json',
        ...(authenticated && csrf ? { 'X-CSRF-Token': csrf } : {}) } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  const text = await response.text();
  assert.ok(!text.includes(bootstrapToken), 'bootstrap token must never be read back');
  assert.ok(!text.includes(password), 'password must never be read back');
  let value;
  try { value = JSON.parse(text); } catch { assert.fail(`Expected JSON: ${path}`); }
  return { response, value };
}
try {
  await start();
  const initial = await api('/api/session', { authenticated: false });
  assert.equal(initial.value.initialized, false);
  assert.equal(initial.value.authenticated, false);
  await api('/api/config', { authenticated: false, expected: 401 });
  const htmlResponse = await fetch(address, { signal: AbortSignal.timeout(5000) });
  assert.equal(htmlResponse.status, 200);
  const html = await htmlResponse.text();
  assert.match(html, /<html/i);
  const script = html.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1];
  assert.ok(script && !script.startsWith('http') && !script.includes('..'), 'production local bundle reference required');
  const asset = await fetch(new URL(script, address), { signal: AbortSignal.timeout(5000) });
  assert.equal(asset.status, 200);
  assert.ok((await asset.text()).length > 1000, 'compiled application must be served');
  const login = await api('/api/session/bootstrap', { method: 'POST', authenticated: false,
    body: { bootstrapToken, password } });
  cookie = login.response.headers.get('set-cookie')?.split(';')[0];
  csrf = login.value.csrfToken;
  assert.ok(cookie && csrf);
  assert.match(login.response.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(login.response.headers.get('set-cookie'), /SameSite=Strict/i);
  const config = (await api('/api/config')).value;
  assert.equal(config.config.version, 1);
  assert.equal(config.config.native.token, '');
  const status = (await api('/api/status')).value;
  assert.equal(status.native.configured, false);
  assert.ok(['native', 'account', 'wechat-login', 'onebot'].includes(status.setup.phase));
  const preferences = (await api('/api/preferences')).value;
  preferences.preferences.appearance.mode = 'dark';
  preferences.preferences.appearance.reduceMotion = true;
  await api('/api/preferences', { method: 'PUT', body: {
    revision: preferences.revision, preferences: preferences.preferences,
  } });
  assert.equal((await api('/api/preferences')).value.preferences.appearance.mode, 'dark');
  const updated = structuredClone(config.config);
  updated.gateway.autoStart = false;
  const saved = (await api('/api/config', { method: 'PUT', body: {
    revision: config.revision, config: updated, apply: false,
  } })).value;
  assert.equal(saved.saved, true);
  await stop();
  cookie = ''; csrf = '';
  await start();
  assert.equal((await api('/api/session', { authenticated: false })).value.initialized, true);
  const resumed = await api('/api/session/login', { method: 'POST', authenticated: false, body: { password } });
  cookie = resumed.response.headers.get('set-cookie')?.split(';')[0]; csrf = resumed.value.csrfToken;
  assert.ok(cookie && csrf);
  assert.equal((await api('/api/config')).value.config.gateway.autoStart, false);
  assert.equal((await api('/api/preferences')).value.preferences.appearance.reduceMotion, true);
  await api('/api/session/logout', { method: 'POST', body: {} });
  assert.equal((await api('/api/session')).value.authenticated, false);
  await stop();
  console.log('Management CLI, production assets, authentication, persistence and graceful shutdown smoke passed (synthetic only).');
} finally {
  await stop();
  rmSync(dataRoot, { recursive: true, force: true });
}
