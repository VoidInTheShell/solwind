import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Client, assertMessage, matches, pending } from '../scripts/e2e-real/core.ts';
import { config, download, plan } from '../scripts/e2e-real/run.ts';
import { fixtures } from '../scripts/e2e-real/fixtures.ts';

const execute = promisify(execFile);
const driver = fileURLToPath(new URL('../scripts/e2e-real/run.ts', import.meta.url));

const message = {
  time: Date.now() / 1000, self_id: 1000000001, user_id: 1000000002, message_id: 42,
  post_type: 'message', message_type: 'group', group_id: 1000000003,
  message: [{ type: 'text', data: { text: 'synthetic-marker' } }],
  sender: { wechat: { platform: 'wechat' } },
  wechat: { platform: 'wechat', user: 'wxid_fixture_peer', message_id: 'fixture_message', server_id: '18446744073709551614' },
};
test('matcher excludes unrelated sender, destination, stale events, self events and wrong marker', () => {
  const scope = { peer: message.user_id, group: message.group_id };
  assert(matches(message, scope, Date.now(), 'text', 'synthetic-marker'));
  assert(!matches(message, { ...scope, peer: 9 }, Date.now(), 'text'));
  assert(!matches(message, { ...scope, group: 9 }, Date.now(), 'text'));
  assert(!matches(message, { peer: scope.peer }, Date.now(), 'text'));
  assert(!matches({ ...message, time: 1 }, scope, Date.now(), 'text'));
  assert(!matches({ ...message, post_type: 'message_sent' }, scope, Date.now(), 'text'));
  assert(!matches(message, scope, Date.now(), 'text', 'other-marker'));
  assert(!matches({ ...message, message: 'CQ string' }, scope, Date.now(), 'text'));
});
test('assertion preserves native opaque IDs and requires extension/media fields', () => {
  assert.doesNotThrow(() => assertMessage(message, 'text'));
  assert.throws(() => assertMessage({ ...message, wechat: {} }, 'text'));
  assert.throws(() => assertMessage({ ...message, message_id: '42' }, 'text'));
  assert.throws(() => assertMessage({ ...message, message: [{ type: 'file', data: {} }] }, 'file'));
  assert.throws(() => assertMessage({ ...message, message: [{ type: 'record', data: { file: '' } }] }, 'record'));
});
test('1504 validates signed-off inflight and review shapes without a retry', () => {
  for (const state of ['inflight', 'needs_review']) {
    assert.equal(pending({ status: 'failed', retcode: 1504, message: 'pending', data: { message_id: null, idempotency_key: 'fixture-key', state, wechat_message_ids: [42] } }, 'fixture-key')?.state, state);
  }
  assert.throws(() => pending({ retcode: 1504, status: 'async' }, 'fixture-key'));
  assert.equal(pending({ retcode: 0 }, 'fixture-key'), undefined);
});
test('configuration requires explicit destinations and plan includes full matrix', () => {
  const side = { url: 'ws://localhost:12345/', token: 'synthetic-token', group: 1000000003, peer: 1000000002 };
  assert.equal(config({ A: side, B: side }).delayMs, 3000);
  assert.throws(() => config({ A: { ...side, peer: undefined }, B: side }));
  assert.throws(() => config({ A: { ...side, group: 0 }, B: side }));
  assert.equal(plan().length, 52);
  assert(plan().includes('B→A private sticker-pack'));
});
test('fake Universal WS matches echo with interleaved events and timeout/1504', async () => {
  const server = new WebSocketServer({ port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  let calls = 0;
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-token');
    assert.equal(request.headers['x-client-role'], 'Universal');
    socket.on('message', bytes => {
      const req = JSON.parse(bytes.toString()) as { action: string; echo: string };
      calls++;
      socket.send(JSON.stringify(message));
      if (req.action === 'timeout') return;
      socket.send(JSON.stringify({ echo: req.echo, status: 'failed', retcode: 1504, message: 'pending', data: { message_id: null, idempotency_key: 'fixture-key', state: 'inflight', wechat_message_ids: [] } }));
    });
  });
  const client = new Client(`ws://localhost:${address.port}/`, 'synthetic-token', 200);
  try {
    await client.ready();
    const since = Date.now();
    const response = await client.call('send_private_msg', {});
    assert.equal(pending(response, 'fixture-key')?.state, 'inflight');
    assert.equal((await client.wait(e => matches(e, { peer: message.user_id, group: message.group_id }, since, 'text', 'synthetic-marker'), since)).message_id, 42);
    assert.equal(calls, 1, 'uncertain send was not retried');
    await assert.rejects(client.call('timeout'), /action timeout/);
  } finally { client.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
test('media downloader requires gateway path, content type and nonempty body', async () => {
  const server = createServer((req, res) => { res.setHeader('content-type', req.url === '/media/bad' ? 'text/html' : 'image/png'); res.end('synthetic-image'); });
  server.listen(0); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  try {
    await download(`http://localhost:${address.port}/media/good`, 'image', 1000);
    await assert.rejects(download(`http://localhost:${address.port}/media/bad`, 'image', 1000));
    await assert.rejects(download(`http://localhost:${address.port}/not-media`, 'image', 1000));
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
test('dry run prints matrix without connecting or exposing configured tokens', async () => {
  const side = { url: 'ws://localhost:1/', token: 'synthetic-secret', group: 1000000003, peer: 1000000002 };
  const { stdout } = await execute(process.execPath, [driver, '--dry-run'], { env: { ...process.env, SOLWIND_E2E_CONFIG: JSON.stringify({ A: side, B: side }) } });
  assert(stdout.includes('DRY RUN'));
  for (const entry of plan()) assert(stdout.includes(entry));
  assert(!stdout.includes(side.token));
});
test('same-account preflight stops before every send and writes incomplete matrix report', async () => {
  const output = await mkdtemp(join(tmpdir(), 'solwind-e2e-test-report-'));
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const calls: string[] = [];
  server.on('connection', socket => socket.on('message', bytes => {
    const request = JSON.parse(bytes.toString()) as { action: string; echo: string };
    calls.push(request.action);
    socket.send(JSON.stringify({ echo: request.echo, retcode: 0, status: 'ok', data: { user_id: 1000000001, wechat: { user: 'wxid_fixture_same_account' } } }));
  }));
  const side = { url: `ws://127.0.0.1:${address.port}/`, token: 'synthetic-secret', group: 1000000003, peer: 1000000002 };
  try {
    await assert.rejects(execute(process.execPath, [driver, '--output', output], { env: { ...process.env, SOLWIND_E2E_CONFIG: JSON.stringify({ A: side, B: side }) } }));
    assert.deepEqual(calls, ['get_login_info', 'get_login_info']);
    const report = await readFile(join(output, 'report.json'), 'utf8');
    const parsed = JSON.parse(report) as { results: { status: string }[] };
    assert.equal(parsed.results.filter(r => r.status === 'manual').length, 52);
    assert.equal(parsed.results.filter(r => r.status === 'fail').length, 1);
    assert(!report.includes(side.token)); assert(!report.includes('wxid_fixture_same_account'));
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await rm(output, { recursive: true }); }
});
test('fixtures generate nonempty PNG, PCM WAV and text locally', async () => {
  const fixture = await fixtures();
  try {
    const png = Buffer.from(fixture.media.image.slice('base64://'.length), 'base64');
    const wav = Buffer.from(fixture.media.record.slice('base64://'.length), 'base64');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 16000);
    assert(wav.length > 44); assert(fixture.media.file.startsWith('base64://'));
  } finally { await rm(fixture.directory, { recursive: true }); }
});
