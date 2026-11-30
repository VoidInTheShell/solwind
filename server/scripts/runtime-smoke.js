import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigStore } from '../src/config/store.ts';

const dir = mkdtempSync(join(tmpdir(), 'solwind-process-'));
let fake, child;
try {
  let upstream;
  const managed = process.env.SOLWIND_SMOKE_MANAGED === '1';
  if (!managed) {
    fake = spawn(process.execPath, ['test/support/fake-agent-wechat/cli.ts', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    fake.stdout.on('data', bytes => { output += bytes; });
    for (let n = 0; n < 500 && !output.includes('Token:'); n++) await delay(10);
    const url = /URL: (.+)/.exec(output)?.[1], account = /Account: (.+)/.exec(output)?.[1], token = /Token: (.+)/.exec(output)?.[1];
    assert.ok(url && account && token);
    const tokenFile = join(dir, 'token'); writeFileSync(tokenFile, token, { mode: 0o600 });
    upstream = { 'upstream.mode': 'headless', 'upstream.url': url, 'upstream.accountId': account, 'upstream.tokenFile': tokenFile };
  } else upstream = { 'upstream.mode': 'managed' };
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  if (!managed) {
    execFileSync(process.execPath, ['deploy/configure-headless.js', upstream['upstream.url'], upstream['upstream.accountId']], {
      env: { ...process.env, SOLWIND_DATA_DIR: dir, SOLWIND_BIND: '127.0.0.1', SOLWIND_PORT: String(port) }, stdio: 'pipe',
    });
  }
  const config = new ConfigStore({ dataDir: dir, displayDataDir: dir });
  await config.patchGlobal(config.revision, { ...upstream, 'manager.host': '127.0.0.1', 'manager.port': port });
  for (let attempt = 0; attempt < 2; attempt++) {
    child = spawn(process.execPath, ['deploy/entry.js'], { env: { ...process.env, SOLWIND_DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', bytes => { output += bytes; }); child.stderr.on('data', bytes => { output += bytes; });
    for (let n = 0; n < 500 && !output.includes('solwind_started'); n++) { assert.equal(child.exitCode, null, output); await delay(10); }
    assert.match(output, /solwind_started/);
    const session = await (await fetch(`http://127.0.0.1:${port}/api/session`)).json();
    assert.equal(session.managed, managed);
    const panel = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(panel.status, 200);
    assert.match(await panel.text(), /<html/);
    const health = spawn(process.execPath, ['deploy/healthcheck.js'], { env: { ...process.env, SOLWIND_DATA_DIR: dir }, stdio: 'inherit' });
    const [healthCode] = await once(health, 'exit'); assert.equal(healthCode, 0);
    if (managed) {
      const token = readFileSync(join(dir, 'native', 'api-token'), 'utf8').trim();
      let ready = false;
      for (let n = 0; n < 500 && !ready; n++) { ready = await fetch('http://127.0.0.1:6174/v1/status', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.ok).catch(() => false); if (!ready) await delay(10); }
      assert.ok(ready);
    }
    console.log(output.trim());
    const exit = once(child, 'exit'); child.kill('SIGTERM'); const [code] = await exit; assert.equal(code, 0); child = undefined;
  }
  console.log('Solwind process startup/restart smoke passed (' + (managed ? 'bundled daemon; no login/send' : 'fake-agent-wechat CLI') + ').');
} finally {
  child?.kill('SIGKILL');
  if (fake) { const exit = once(fake, 'exit'); fake.kill('SIGTERM'); await exit; }
  rmSync(dir, { recursive: true, force: true });
}
