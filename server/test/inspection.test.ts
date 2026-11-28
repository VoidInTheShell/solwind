import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { NativeClient } from '../src/native/client.ts';

test('read-only snapshot cursor uses the exact native boundary and rejects lossy numeric values', async t => {
  let boundary = '9007199254740993000';
  const server = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/v1/accounts/account/threads?limit=1');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ asOfEventCursor: boundary }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new NativeClient({ url: `http://127.0.0.1:${server.address().port}`, token: 'fixture-token', accountId: 'account' });
  assert.equal(await client.snapshotCursor(), boundary);
  for (const bad of [1, null, '', '-1', '1.5', '9'.repeat(20)]) {
    boundary = bad;
    await assert.rejects(client.snapshotCursor(), { code: 'invalid_response' });
  }
});
