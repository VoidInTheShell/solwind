import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadConfig } from '../src/config/environment.ts';
import { Store } from '../src/store/sqlite.ts';
import { textContent } from '../src/actions/dispatcher.ts';
import { startTransports } from '../src/transport/endpoints.ts';

const env = { WECHAT_ACCOUNT_ID: 'fixture', WECHAT_TOKEN: 'fixture-native-token', ONEBOT_ACCESS_TOKEN: 'fixture-onebot-token' };

test('configuration requires secrets and exact safe inputs; file secrets do not expose their contents', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'onebot-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'secret'); await writeFile(file, 'fixture-native-token\n', { mode: 0o600 });
  const config = loadConfig({ ...env, WECHAT_TOKEN: '', WECHAT_TOKEN_FILE: file });
  assert.equal(config.nativeToken, env.WECHAT_TOKEN);
  for (const patch of [ { ONEBOT_ACCESS_TOKEN: '' }, { WECHAT_TOKEN_FILE: file }, { ONEBOT_HOST: 'public.invalid' },
    { ONEBOT_PORT: '-1' }, { WECHAT_ACCOUNT_ID: '../other' }, { ONEBOT_REVERSE_URL: 'ws://other.invalid/' },
    { ONEBOT_REVERSE_URL: 'wss://other.invalid/?access_token=private' }, { WECHAT_INITIAL_CURSOR: '-1' } ]) {
    assert.throws(() => loadConfig({ ...env, ...patch }), /^Error: Invalid configuration:/);
  }
  assert.equal(loadConfig({ ...env, ONEBOT_REVERSE_URL: 'wss://example.invalid/onebot' }).transports.reverseToken, env.ONEBOT_ACCESS_TOKEN);
});

test('plain text CQ escaping and HTTP boolean strings are lossless', () => {
  assert.equal(textContent('a&#91;b&#93;&amp;'), 'a[b]&');
  assert.equal(textContent('a&#91;b&#93;&amp;', 'true'), 'a&#91;b&#93;&amp;');
  assert.equal(textContent('[CQ:at,qq=all]', '1'), '[CQ:at,qq=all]');
  assert.throws(() => textContent('[CQ:at,qq=all]', 'false'), { code: 'unsupported_message_segment' });
  assert.equal(textContent([{ type: 'text', data: { text: '&amp;[CQ:literal]' } }]), '&amp;[CQ:literal]');
});

test('SIGTERM aborts stalled native startup, releases SQLite, and never opens a listener', { timeout: 6000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'onebot-startup-'));
  const sockets = new Set();
  const server = http.createServer((_req, _res) => { server.emit('fixture_request'); });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const requested = once(server, 'fixture_request');
  const child = spawn(process.execPath, ['src/index.ts'], { env: { ...process.env, ...env,
    WECHAT_TOKEN_FILE: '', ONEBOT_ACCESS_TOKEN_FILE: '',
    WECHAT_URL: `http://127.0.0.1:${server.address().port}`, WECHAT_REQUEST_TIMEOUT_MS: '120000',
    ONEBOT_DB: join(dir, 'gateway.sqlite'), ONEBOT_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', bytes => { output += bytes; }); child.stderr.resume();
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await requested;
  child.kill('SIGTERM');
  const [code, signal] = await exited;
  assert.equal(code, 0); assert.equal(signal, null); assert.equal(output, '');
  const store = new Store({ path: join(dir, 'gateway.sqlite') }); store.close();
});

test('HTTP body admission bounds partial requests before buffering and recovers reservations', { timeout: 10000 }, async t => {
  const transport = await startTransports({ config: { host: '127.0.0.1', port: 0, accessToken: 'fixture-token', heartbeatMs: 60000 },
    dispatch: async () => ({ retcode: 0 }), selfId: 1, status: () => ({ online: true, good: true }) });
  const requests = [];
  t.after(async () => { for (const req of requests) req.destroy(); await transport.close(); });
  const port = transport.address().port;
  for (let i = 0; i < 32; i++) {
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/get_status',
      headers: { Authorization: 'Bearer fixture-token', Expect: '100-continue', 'Content-Length': 262144 } });
    requests.push(request); request.on('error', () => {});
    const continuation = once(request, 'continue'); request.flushHeaders(); await continuation;
    request.write('x');
  }
  const overloaded = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(overloaded.status, 503); await overloaded.arrayBuffer();
  for (const request of requests) request.destroy();
  const deadline = Date.now() + 3000;
  while (true) {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    await response.arrayBuffer(); if (response.status === 200) break;
    assert.ok(Date.now() < deadline); await delay(10);
  }
});
