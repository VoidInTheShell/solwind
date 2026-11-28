import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startFakeNative } from '../test/fake-native.js';
import WebSocket from 'ws';

const native = await startFakeNative();
const directory = await mkdtemp(join(tmpdir(), 'onebot-cli-smoke-'));
let child, ws;
try {
  child = spawn(process.execPath, ['src/index.js'], { env: {
    ...process.env, WECHAT_URL: native.url, WECHAT_ACCOUNT_ID: native.accountId,
    WECHAT_TOKEN: 'fixture-native-token', WECHAT_TOKEN_FILE: '',
    ONEBOT_ACCESS_TOKEN: 'fixture-onebot-token', ONEBOT_ACCESS_TOKEN_FILE: '',
    ONEBOT_DB: join(directory, 'gateway.sqlite'), ONEBOT_HOST: '127.0.0.1', ONEBOT_PORT: '0',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = once(child, 'exit');
  let output = '', diagnostics = '';
  child.stderr.on('data', bytes => { diagnostics += bytes.toString(); });
  const address = await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('CLI startup timed out')), 10000);
    ended.then(() => { clearTimeout(deadline); reject(new Error(`CLI exited before ready: ${diagnostics}`)); });
    child.stdout.on('data', bytes => {
      output += bytes;
      if (!output.includes('\n')) return;
      try { const event = JSON.parse(output.trim().split('\n')[0]); clearTimeout(deadline); resolve(event); }
      catch (error) { clearTimeout(deadline); reject(error); }
    });
  });
  const base = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const call = async (action, params = {}) => {
    const response = await fetch(`${base}/${action}`, { method: 'POST',
      headers: { Authorization: 'Bearer fixture-onebot-token', 'Content-Type': 'application/json' }, body: JSON.stringify(params) });
    const result = await response.json(); assert.equal(result.retcode, 0, JSON.stringify(result)); return result.data;
  };
  const [friend] = await call('get_friend_list');
  const receipt = await call('send_private_msg', { user_id: friend.user_id, message: 'isolated smoke', idempotency_key: 'container-smoke' });
  assert.ok(receipt.message_id > 0); assert.equal(native.sends.length, 1);
  ws = new WebSocket(`${base.replace('http:', 'ws:')}/event`, { headers: { Authorization: 'Bearer fixture-onebot-token' } });
  const received = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Inbound event timed out')), 5000);
    ws.on('message', data => {
      const event = JSON.parse(data);
      if (event.post_type === 'message') { clearTimeout(deadline); resolve(event); }
    });
    ws.once('error', reject);
  });
  await once(ws, 'open');
  await native.emit({ body: 'fixture inbound' });
  assert.equal((await received).message[0].data.text, 'fixture inbound');
  ws.terminate(); ws = undefined;
  const shutdownDeadline = setTimeout(() => child.kill('SIGKILL'), 5000);
  child.kill('SIGTERM');
  const [code, signal] = await ended;
  clearTimeout(shutdownDeadline);
  assert.equal(signal, null); assert.equal(code, 0);
  console.log('CLI container smoke passed: HTTP send, SSE → OneBot WebSocket, graceful shutdown; synthetic account only.');
} finally {
  ws?.terminate();
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'exit'); child.kill('SIGKILL'); await closed;
  }
  await native.close();
  await rm(directory, { recursive: true, force: true });
}
