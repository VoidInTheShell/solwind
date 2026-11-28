import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Store } from '../src/store/sqlite.ts';

const moduleUrl = new URL('../src/store/sqlite.ts', import.meta.url).href;
const binding = { serverId: 'server-1', accountId: '90071992547409931234', ownUsername: 'wxid_self' };
const isCode = code => cause => cause.code === code;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'onebot-store-'));
  chmodSync(dir, 0o700);
  const path = join(dir, 'store.sqlite');
  const stores = [];
  const open = options => {
    const store = new Store({ path, ...options });
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, path, open };
}

test('persistent mappings preserve opaque IDs, separate namespaces, and retain history', t => {
  const { open, path } = fixture(t);
  let store = open();
  store.bind(binding);
  const native = '900719925474099312345678901234567890';
  const user = store.peer('user', native);
  const group = store.peer('group', native);
  const message = store.message(native);
  assert.ok(Number.isSafeInteger(user) && user > 0);
  assert.ok(Number.isSafeInteger(group) && group > 0);
  assert.notEqual(user, group);
  assert.ok(Number.isInteger(message) && message > 0 && message <= 2147483647);
  assert.equal(store.peer('user', native), user);
  assert.equal(store.peer('group', native), group);
  assert.equal(store.message(native), message);
  assert.equal(store.nativePeer('user', user), native);
  assert.equal(store.nativePeer('group', group), native);
  assert.equal(store.nativePeer('group', user), undefined);
  assert.equal(store.nativeMessage(message), native);
  assert.equal(store.nativeMessage(10000), undefined);
  store.acceptEvent('1', { message_id: message, user_id: user });
  const [{ id }] = store.pending();
  assert.equal(store.delivered(id), true);
  assert.equal(store.delivered(id), false);
  store.close();
  assert.equal(existsSync(`${path}.lock`), false);
  store = open();
  store.bind(binding);
  assert.equal(store.peer('user', native), user);
  assert.equal(store.peer('group', native), group);
  assert.equal(store.message(native), message);
  assert.equal(store.nativeMessage(message), native);
  assert.deepEqual(store.pending(), []);
  assert.equal(store.cursor, '1');
  assert.ok(store.message('another') > message);
});

test('binding is durable, refuses every identity mismatch and isolates databases', t => {
  const { open, dir } = fixture(t);
  let store = open();
  store.bind(binding);
  store.bind({ ownUsername: binding.ownUsername, accountId: binding.accountId, serverId: binding.serverId });
  for (const field of Object.keys(binding)) {
    assert.throws(() => store.bind({ ...binding, [field]: 'different' }), isCode('binding_mismatch'));
  }
  store.close();
  store = open();
  assert.throws(() => store.bind({ ...binding, accountId: 'other-account' }), isCode('binding_mismatch'));
  store.bind(binding);
  const other = new Store({ path: join(dir, 'other.sqlite') });
  try {
    other.bind({ ...binding, accountId: 'other-account' });
    other.peer('user', 'private-to-other');
    other.message('private-message');
    other.beginSend('private-key', { text: 'fake' });
    other.acceptEvent('40', { post_type: 'message' });
    assert.equal(store.nativePeer('user', 1), undefined);
    assert.equal(store.nativeMessage(1), undefined);
    assert.equal(store.send('private-key'), undefined);
    assert.equal(store.cursor, '0');
    assert.equal(store.pendingCount(), 0);
  } finally { other.close(); }
});

test('outbox capacity and replay cursor are atomic and persistent', t => {
  const { open, path } = fixture(t);
  let store = open({ maxPending: 2 });
  assert.equal(store.cursor, '0');
  assert.equal(store.acceptEvent('1', { n: 1 }), true);
  assert.equal(store.acceptEvent('90071992547409931234', { n: 2 }), true);
  const before = store.pending();
  assert.equal(store.acceptEvent('90071992547409931234', { n: 999 }), false);
  assert.equal(store.acceptEvent('2', { n: 999 }), false);
  assert.deepEqual(store.pending(), before);
  assert.throws(() => store.acceptEvent('90071992547409931235', { n: 3 }), isCode('outbox_full'));
  assert.equal(store.cursor, '90071992547409931234');
  assert.equal(store.pendingCount(), 2);
  store.close();
  store = open({ maxPending: 2 });
  assert.equal(store.cursor, '90071992547409931234');
  assert.deepEqual(store.pending(), before);
  assert.deepEqual(store.pending(1), [before[0]]);
  assert.deepEqual(store.pending(0), []);
  // Skipped/unsupported events may advance the cursor without taking outbox space.
  assert.equal(store.acceptEvent('90071992547409931235', null), true);
  assert.equal(store.pendingCount(), 2);
  store.delivered(before[0].id);
  assert.equal(store.acceptEvent('090071992547409931236', { n: 3 }), true);
  assert.equal(store.cursor, '90071992547409931236');
  assert.ok(store.pending()[1].id > before[1].id);
  // Native cursor association is persisted, although pending intentionally hides it.
  const inspect = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(inspect.prepare('SELECT cursor FROM outbox ORDER BY id DESC LIMIT 1').get().cursor, store.cursor);
  } finally { inspect.close(); }
  const detached = store.pending();
  detached[0].event.n = 999;
  assert.equal(store.pending()[0].event.n, 2);
});

test('SQLite failures roll back outbox and cursor together', t => {
  const { open, path } = fixture(t);
  const initial = open();
  initial.acceptEvent('1', { n: 1 });
  initial.close();
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TRIGGER refuse_cursor BEFORE UPDATE ON metadata
      WHEN NEW.key='cursor' BEGIN SELECT RAISE(ABORT, 'injected cursor failure'); END`);
  } finally { db.close(); }
  const store = open();
  assert.throws(() => store.acceptEvent('2', { n: 2 }), /injected cursor failure/);
  assert.equal(store.cursor, '1');
  assert.equal(store.pendingCount(), 1);
  assert.deepEqual(store.pending()[0].event, { n: 1 });
  store.close();
  const restarted = open();
  assert.equal(restarted.cursor, '1');
  assert.equal(restarted.pendingCount(), 1);
});

test('zero capacity still permits null events; invalid events never advance cursor', t => {
  const { open } = fixture(t);
  const store = open({ maxPending: 0 });
  assert.throws(() => store.acceptEvent('1', { ok: true }), isCode('outbox_full'));
  assert.equal(store.cursor, '0');
  assert.equal(store.acceptEvent('1', null), true);
  for (const cursor of ['', '-1', '+1', '1.0', '1e2', ' 2', '2\n', 2, 2n]) {
    assert.throws(() => store.acceptEvent(cursor, null), isCode('invalid_input'));
  }
  for (const event of [undefined, 'event', [], { bad: undefined }, { bad: 1n }, { bad: Infinity }]) {
    assert.throws(() => store.acceptEvent('2', event), isCode('invalid_input'));
    assert.equal(store.cursor, '1');
  }
});

test('send intents use canonical nested JSON, survive restart without replay, and return snapshots', t => {
  const { open } = fixture(t);
  let store = open();
  const payload = { text: "fake ' ; --", options: { z: 1, a: [true, null, { b: 2, a: 1 }] } };
  const first = store.beginSend("key-'?", payload);
  assert.deepEqual(first, {
    key: "key-'?", payload, state: 'prepared', nativeSendId: null, messageId: null, errorCode: null,
  });
  const equivalent = { options: { a: [true, null, { a: 1, b: 2 }], z: 1 }, text: payload.text };
  assert.deepEqual(store.beginSend(first.key, equivalent), first);
  assert.throws(() => store.beginSend(first.key, { ...payload, text: 'changed' }), isCode('idempotency_conflict'));
  assert.equal(store.send('absent'), undefined);
  assert.equal(store.updateSend(first.key, { state: 'inflight', nativeSendId: '90071992547409931234' }).state, 'inflight');
  store.beginSend('prepared', {});
  store.close();
  store = open();
  assert.equal(store.send('prepared').state, 'prepared');
  assert.equal(store.send(first.key).state, 'inflight');
  assert.equal(store.beginSend(first.key, payload).state, 'inflight');
  const messageId = store.message('native-send-result');
  const updated = store.updateSend(first.key, { state: 'accepted', messageId, errorCode: 'recipient_delivery_unknown' });
  assert.equal(updated.nativeSendId, '90071992547409931234');
  assert.equal(updated.messageId, messageId);
  assert.equal(updated.errorCode, 'recipient_delivery_unknown');
  updated.payload.options.z = 999;
  assert.equal(store.send(first.key).payload.options.z, 1);
  store.close();
  store = open();
  assert.equal(store.send(first.key).messageId, messageId);
  assert.equal(store.send(first.key).state, 'accepted');
  assert.equal(store.updateSend(first.key, { nativeSendId: null, messageId: null, errorCode: null }).errorCode, null);
});

test('send validation rejects unsupported/unsafe JSON and patches without altering intent', t => {
  const { open } = fixture(t);
  const store = open();
  const cycle = {}; cycle.self = cycle;
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { throw new Error('getter ran'); } });
  const invalidPayloads = [undefined, new Date(), { bad: undefined }, { bad: () => 1 }, { bad: Symbol() },
    { bad: 1n }, { bad: NaN }, { bad: Infinity }, { bad: Number.MAX_SAFE_INTEGER + 1 },
    { bad: '\ud800' }, { bad: new Array(1) }, cycle, accessor, { body: 'x'.repeat(1_048_576) }];
  for (const payload of invalidPayloads) {
    assert.throws(() => store.beginSend('bad', payload), isCode('invalid_input'));
    assert.equal(store.send('bad'), undefined);
  }
  for (const [index, payload] of [null, [], 'text', 1, true].entries()) {
    assert.deepEqual(store.beginSend(`json-${index}`, payload).payload, payload);
  }
  store.beginSend('key', { ordinary: null });
  const initial = store.send('key');
  for (const patch of [null, [], { key: 'changed' }, { payload: {} }, { state: null },
    { state: '' }, { nativeSendId: 123 }, { messageId: '1' }, { messageId: 2147483648 },
    { errorCode: undefined }, accessor]) {
    assert.throws(() => store.updateSend('key', patch), isCode('invalid_input'));
    assert.deepEqual(store.send('key'), initial);
  }
  assert.throws(() => store.updateSend('absent', { state: 'failed' }), isCode('send_not_found'));
  assert.deepEqual(store.updateSend('key', {}), initial);
  // Prototype-shaped keys are JSON data, not SQL or JS prototype mutations.
  const payload = JSON.parse('{"__proto__":{"polluted":true},"constructor":"safe"}');
  assert.deepEqual(store.beginSend('prototype', payload).payload, payload);
  assert.equal({}.polluted, undefined);
});

test('invalid IDs, strings and configuration are rejected at every boundary', t => {
  const { open, path } = fixture(t);
  for (const maxPending of [-1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => new Store({ path, maxPending }), isCode('invalid_input'));
  }
  const store = open();
  for (const value of ['', ' ', '\0', 1, 1n, null, undefined, '\ud800']) {
    assert.throws(() => store.peer('user', value), isCode('invalid_input'));
    assert.throws(() => store.message(value), isCode('invalid_input'));
    assert.throws(() => store.beginSend(value, {}), isCode('invalid_input'));
    assert.throws(() => store.bind({ ...binding, accountId: value }), isCode('invalid_input'));
  }
  for (const value of [0, -1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => store.nativePeer('user', value), isCode('invalid_input'));
    assert.throws(() => store.nativeMessage(value), isCode('invalid_input'));
    assert.throws(() => store.delivered(value), isCode('invalid_input'));
  }
  assert.throws(() => store.nativeMessage(2147483648), isCode('invalid_input'));
  assert.throws(() => store.peer('channel', 'id'), isCode('invalid_input'));
  assert.throws(() => store.nativePeer('channel', 1), isCode('invalid_input'));
  assert.throws(() => store.pending(-1), isCode('invalid_input'));
  assert.throws(() => store.pending('1'), isCode('invalid_input'));
});

test('message int32 and peer safe-integer exhaustion never wrap or corrupt history', t => {
  const { open, path } = fixture(t);
  const first = open();
  first.close();
  const db = new DatabaseSync(path);
  try {
    db.prepare('INSERT INTO messages VALUES (?,?)').run(2147483647, 'last-message');
    db.prepare('INSERT INTO peers VALUES (?,?,?)').run(Number.MAX_SAFE_INTEGER, 'user', 'last-peer');
  } finally { db.close(); }
  const store = open();
  assert.equal(store.message('last-message'), 2147483647);
  assert.equal(store.peer('user', 'last-peer'), Number.MAX_SAFE_INTEGER);
  assert.throws(() => store.message('overflow-message'), isCode('id_exhausted'));
  assert.throws(() => store.peer('group', 'overflow-peer'), isCode('id_exhausted'));
  assert.equal(store.nativeMessage(2147483647), 'last-message');
  assert.equal(store.nativePeer('user', Number.MAX_SAFE_INTEGER), 'last-peer');
});

test('duplicate owner is refused without removing the original lock', t => {
  const { open, path } = fixture(t);
  const owner = open();
  const lock = readFileSync(`${path}.lock`, 'utf8');
  assert.throws(() => new Store({ path }), isCode('store_locked'));
  assert.equal(readFileSync(`${path}.lock`, 'utf8'), lock);
  owner.message('still-working');
  owner.close();
  const next = open();
  assert.equal(next.message('still-working'), 1);
});

test('live child owner is refused; SIGKILL lock is reclaimed without losing prepared/inflight data', async t => {
  const { path, open } = fixture(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { Store } from ${JSON.stringify(moduleUrl)};
    const store = new Store({ path: ${JSON.stringify(path)} });
    store.bind(${JSON.stringify(binding)});
    store.message('crash-message');
    store.beginSend('prepared', { text: 'fake' });
    store.beginSend('inflight', {});
    store.updateSend('inflight', { state: 'inflight' });
    store.acceptEvent('90071992547409930', { post_type: 'message' });
    process.send('ready');
    process.on('message', () => {});
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const ready = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(([code]) => { throw new Error(`Child exited before ready: ${code}`); }),
  ]);
  assert.equal(ready[0], 'ready');
  const lock = readFileSync(`${path}.lock`, 'utf8');
  assert.throws(() => new Store({ path }), isCode('store_locked'));
  assert.equal(readFileSync(`${path}.lock`, 'utf8'), lock);
  const exit = once(child, 'exit');
  child.kill('SIGKILL');
  await exit;
  assert.equal(existsSync(`${path}.lock`), true);
  const recovered = open();
  assert.equal(recovered.nativeMessage(1), 'crash-message');
  assert.equal(recovered.cursor, '90071992547409930');
  assert.equal(recovered.pendingCount(), 1);
  assert.equal(recovered.send('prepared').state, 'prepared');
  assert.equal(recovered.send('inflight').state, 'inflight');
  assert.notEqual(readFileSync(`${path}.lock`, 'utf8'), lock);
});

test('crash during lock creation and Linux PID reuse are recoverable; unknown live PID is not stolen', t => {
  const { path, open } = fixture(t);
  const initial = open(); initial.close();
  writeFileSync(`${path}.lock`, '{"pid":', { mode: 0o600 });
  const recovered = open(); recovered.close();
  writeFileSync(`${path}.lock`, '', { mode: 0o600 });
  const empty = open(); empty.close();
  if (process.platform === 'linux') {
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: process.pid, start: 'not-this-process', boot: 'old-boot' }), { mode: 0o600 });
    const reused = open(); reused.close();
  }
  writeFileSync(`${path}.lock`, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  assert.throws(() => new Store({ path }), isCode('store_locked'));
  assert.equal(JSON.parse(readFileSync(`${path}.lock`, 'utf8')).pid, process.pid);
});

test('private directories and db/lock permissions do not depend on permissive umask', t => {
  const { dir, path, open } = fixture(t);
  const previous = process.umask(0);
  let store;
  try { store = open({ path: join(dir, 'created', 'nested', 'db.sqlite') }); }
  finally { process.umask(previous); }
  assert.equal(statSync(join(dir, 'created')).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'created', 'nested')).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'created', 'nested', 'db.sqlite')).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'created', 'nested', 'db.sqlite.lock')).mode & 0o777, 0o600);
  store.close();
  const wide = join(dir, 'existing-wide');
  mkdirSync(wide, { mode: 0o755 }); chmodSync(wide, 0o755);
  assert.throws(() => new Store({ path: join(wide, 'db.sqlite') }), isCode('unsafe_path'));
  assert.equal(statSync(wide).mode & 0o777, 0o755);
  assert.equal(existsSync(join(wide, 'db.sqlite')), false);
  writeFileSync(path, '', { mode: 0o644 }); chmodSync(path, 0o644);
  const hardened = open();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(`${path}.lock`).mode & 0o777, 0o600);
  hardened.close();
});

test('symlink db, lock, sidecars, and parent directories are refused without touching targets', t => {
  const { dir, path } = fixture(t);
  const target = join(dir, 'target');
  writeFileSync(target, 'unchanged', { mode: 0o644 }); chmodSync(target, 0o644);
  for (const unsafe of [path, `${path}.lock`, `${path}-journal`, `${path}-wal`, `${path}-shm`]) {
    symlinkSync(target, unsafe);
    assert.throws(() => new Store({ path }), isCode('unsafe_path'));
    assert.equal(lstatSync(unsafe).isSymbolicLink(), true);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
    assert.equal(statSync(target).mode & 0o777, 0o644);
    rmSync(unsafe);
  }
  const real = join(dir, 'real'); mkdirSync(real, { mode: 0o700 });
  const link = join(dir, 'linked'); symlinkSync(real, link);
  assert.throws(() => new Store({ path: join(link, 'db.sqlite') }), isCode('unsafe_path'));
  assert.equal(existsSync(join(real, 'db.sqlite')), false);
});

test('simultaneous stale-lock recoverers never both acquire ownership', t => {
  const { open, path } = fixture(t);
  const store = open(); store.close();
  writeFileSync(`${path}.lock`, '', { mode: 0o600 });
  // Both children start at approximately the same time and retain ownership
  // until their peer has made its attempt. No arbitrary timing sleeps.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    const source = ${JSON.stringify(`
      import { Store } from ${JSON.stringify(moduleUrl)};
      let store;
      process.on('message', message => {
        if (message === 'go') {
          try { store = new Store({ path: ${JSON.stringify(path)} }); process.send('owned'); }
          catch (error) { process.send(error.code); }
        } else { store?.close(); process.exit(); }
      });
      process.send('ready');
    `)};
    const children = [0, 1].map(() => spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore','ignore','ignore','ipc'] }));
    let ready = 0; const results = [];
    for (const child of children) child.on('message', value => {
      if (value === 'ready') { if (++ready === 2) children.forEach(c => c.send('go')); }
      else { results.push(value); if (results.length === 2) { console.log(JSON.stringify(results)); children.forEach(c => c.send('close')); } }
    });
  `], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).sort(), ['owned', 'store_locked'].sort());
  const next = open();
  assert.equal(next.cursor, '0');
});

test('close is idempotent and closed operations fail explicitly', t => {
  const { open } = fixture(t);
  const store = open();
  store.close(); store.close();
  for (const operation of [() => store.cursor, () => store.pending(), () => store.pendingCount(),
    () => store.peer('user', 'a'), () => store.message('a'), () => store.send('a'),
    () => store.bind(binding), () => store.beginSend('a', {}), () => store.acceptEvent('1', null)]) {
    assert.throws(operation, isCode('store_closed'));
  }
});
