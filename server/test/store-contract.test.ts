import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { ContractStore, candidatePeerNumber, candidateMessageNumber } from '../src/store/contract-store.ts';
import type { ContractStoreOptions } from '../src/store/contract-store.ts';
import type { InboundDelivery, SendIntentRow } from '../src/contract/store.ts';
import type { NativeEvent } from '../src/contract/native.ts';

const at = '2026-01-01T00:00:00.000Z';
const binding = { serverId: 'fixture_server', accountId: 'fixture_account', ownUsername: 'wxid_fixture_self' };
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'contract-store-'));
  const path = join(dir, 'store.sqlite');
  const stores: ContractStore[] = [];
  const open = (options: Partial<ContractStoreOptions> = {}) => {
    const store = new ContractStore({ path, now: () => at, ...options });
    stores.push(store);
    store.bind(binding);
    return store;
  };
  t.after(() => { for (const store of stores) store.close(); rmSync(dir, { recursive: true, force: true }); });
  const sql = (work: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path);
    try { work(db); } finally { db.close(); }
  };
  return { path, open, sql };
}
function event(cursor: string): NativeEvent {
  return { cursor, kind: 'message.committed', createdAt: at,
    data: { messageId: `fixture_message_${cursor}`, threadId: 'wxid_fixture_alice', origin: 'live', direction: 'incoming' } };
}
function delivery(endpointId = 'fixture_a', eventIndex = 0): InboundDelivery {
  return { endpointId, eventIndex, event: { time: 1, self_id: 1, post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect' } };
}
function intent(endpointId = 'fixture_a', callerKey = 'fixture_key', partIndex = 0): SendIntentRow {
  const key = `${callerKey}#${partIndex}`;
  return { endpoint_id: endpointId, caller_key: callerKey, part_index: partIndex, key, upstream_key: `${endpointId}:${key}`,
    payload_hash: 'fixture_hash', payload: '{}', action: 'send_msg', thread_id: 'wxid_fixture_alice', state: 'prepared',
    native_send_id: null, native_job_id: null, message_num: null, server_id: null, error_code: null, failure_detail: null,
    created_at: at, updated_at: at, expires_at: null };
}

test('contract hash vectors pin salt, prefixes, BE truncation and message separator', () => {
  assert.equal(candidatePeerNumber('user', 'wxid_fixture_alice'), 1674053189);
  assert.equal(candidatePeerNumber('group', 'fixture_room@chatroom'), 1180056395);
  assert.equal(candidatePeerNumber('user', 'wxid_fixture_alice', 'pepper'), 1218008997);
  assert.equal(candidateMessageNumber('fixture_account', 'fixture_message'), 260276173);
  assert.equal(candidateMessageNumber('fixture_account', 'fixture_message', 'pepper'), 1083662210);
});

test('contract binding, private files, stored numbers and salt survive reopening', t => {
  const { open, path } = fixture(t);
  let store = open({ salt: 'pepper' });
  for (const field of Object.keys(binding)) assert.throws(() => store.bind({ ...binding, [field]: 'different' }), { code: 'identity_mismatch' });
  const peer = store.peer('user', 'wxid_fixture_alice');
  const message = store.message(binding.accountId, 'fixture_message', { serverId: '90071992547409939999' });
  assert.equal(store.nativePeer('group', peer.num), undefined);
  assert.equal(store.nativeMessage(123), undefined);
  assert.equal(store.nativeMessage(0), undefined);
  assert.equal(store.nativePeer('user', 0), undefined);
  assert.equal(store.nativePeer('user', 123), undefined);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => open(), { code: 'store_locked' });
  store.close(); store = open({ salt: 'ignored_after_initialization' });
  assert.equal(store.hashSalt(), 'pepper');
  assert.deepEqual(store.peer('user', peer.native), peer);
  assert.deepEqual(store.message(binding.accountId, message.native), message);
});

test('contract collisions probe shared peer space and message space; stored row wins', t => {
  const { open, sql } = fixture(t);
  let store = open(); store.close();
  sql(db => {
    db.prepare('INSERT INTO id_map VALUES (?, ?, ?, ?)').run('group', 'fixture_occupied@chatroom', 1674053189, at);
    db.prepare('INSERT INTO message_map VALUES (?, ?, ?, NULL, ?, ?, ?)')
      .run('fixture_other_account', 'fixture_occupied', 260276173, '', at, '2026-02-01T00:00:00.000Z');
  });
  store = open();
  assert.equal(store.peer('user', 'wxid_fixture_alice').num, 1674053190);
  assert.equal(store.message('fixture_account', 'fixture_message').num, 260276174);
  store.close(); store = open();
  assert.equal(store.peer('user', 'wxid_fixture_alice').num, 1674053190);
  assert.equal(store.message('fixture_account', 'fixture_message').num, 260276174);
});

test('contract caller rollback removes mappings, fanout, delivery ledger and cursor', t => {
  const { open } = fixture(t); const store = open();
  assert.throws(() => store.transaction(() => {
    store.peer('user', 'wxid_fixture_alice'); store.message(binding.accountId, 'fixture_message');
    store.acceptEvent('fixture_consumer', event('opaque:1'), [delivery(), delivery('fixture_b')]);
    throw new Error('fixture rollback');
  }), /fixture rollback/);
  assert.equal(store.nativePeer('user', 1674053189), undefined);
  assert.equal(store.nativeMessage(260276173), undefined);
  assert.equal(store.pending('fixture_a', 100).length, 0);
  assert.equal(store.cursor('fixture_consumer').persisted, '0');
  assert.deepEqual(store.deliveries(binding.accountId, 'fixture_message_opaque:1'), []);
});

test('contract fanout and cursor commit before separate ACK; filtered and unknown advance', t => {
  const { open } = fixture(t); let store = open();
  store.acceptEvent('fixture_consumer', event('opaque:1'), [delivery(), delivery('fixture_b')]);
  assert.equal(store.cursor('fixture_consumer').persisted, 'opaque:1');
  assert.equal(store.cursor('fixture_consumer').acked, '0');
  assert.equal(store.deliveries(binding.accountId, 'fixture_message_opaque:1').length, 2);
  store.close(); store = open();
  store.acceptEvent('fixture_consumer', event('opaque:1'), [delivery(), delivery('fixture_b')]);
  assert.equal(store.pending('fixture_a', 100).length, 1);
  store.markAcked('fixture_consumer', 'opaque:1');
  store.acceptEvent('fixture_consumer', { ...event('opaque:2'), kind: 'future.event', data: {} }, []);
  assert.equal(store.cursor('fixture_consumer').persisted, 'opaque:2');
  assert.equal(store.cursor('fixture_consumer').acked, 'opaque:1');
});

for (const onFull of ['drop_oldest', 'drop_new', 'pause_endpoint'] as const) {
  test(`contract ${onFull} bounds each endpoint independently and keeps ACK moving`, t => {
    const { open } = fixture(t); const store = open();
    const bytes = Buffer.byteLength(JSON.stringify(delivery().event));
    store.setEndpointOutbox('fixture_a', { limitBytes: bytes, onFull });
    store.acceptEvent('fixture_consumer', event('1'), [delivery(), delivery('fixture_b')]);
    store.acceptEvent('fixture_consumer', event('2'), [delivery(), delivery('fixture_b')]);
    store.markAcked('fixture_consumer', '2');
    assert.deepEqual(store.outboxUsage('fixture_a'), { pending: 1, bytes, limitBytes: bytes });
    assert.equal(store.outboxDropped('fixture_a'), 1);
    assert.equal(store.pending('fixture_a', 100)[0].cursor, onFull === 'drop_oldest' ? '2' : '1');
    assert.equal(store.pending('fixture_b', 100).length, 2);
    assert.equal(store.cursor('fixture_consumer').acked, '2');
    store.settleDelivery(store.pending('fixture_a', 100)[0].id, 'delivered');
    store.acceptEvent('fixture_consumer', event('3'), [delivery()]);
    assert.equal(store.pending('fixture_a', 100)[0].cursor, '3');
    store.close(); const reopened = open();
    assert.equal(reopened.outboxDropped('fixture_a'), 1);
  });
}

test('contract oversized event drops only that endpoint, defaults to 1 GiB and never expires pending', t => {
  const { open } = fixture(t); const store = open();
  assert.equal(store.outboxUsage('fixture_a').limitBytes, 1024 * 1024 * 1024);
  store.setEndpointOutbox('fixture_a', { limitBytes: 1 });
  store.acceptEvent('fixture_consumer', event('1'), [delivery(), delivery('fixture_b')]);
  assert.equal(store.outboxDropped('fixture_a'), 1);
  store.purgeExpired('2030-01-01T00:00:00.000Z');
  assert.equal(store.pending('fixture_b', 10).length, 1);
});

test('contract send keys isolate endpoints, preserve parts and reject changed hashes after restart', t => {
  const { open } = fixture(t); let store = open();
  const first = store.beginSend(intent());
  store.beginSend(intent('fixture_a', 'fixture_key', 1)); store.beginSend(intent('fixture_b'));
  store.updateSend('fixture_a', first.key, { state: 'inflight', native_send_id: 'fixture_send' });
  store.close(); store = open();
  assert.equal(store.beginSend(intent()).state, 'inflight');
  assert.throws(() => store.beginSend({ ...intent(), payload_hash: 'different' }), { code: 'idempotency_conflict' });
  assert.deepEqual(store.send('fixture_a', 'fixture_key').map(row => row.upstream_key), ['fixture_a:fixture_key#0', 'fixture_a:fixture_key#1']);
  assert.equal(store.send('fixture_b', 'fixture_key').length, 1);
});

test('contract beginSend derives both keys from the caller identity and part index', t => {
  const { open } = fixture(t); const store = open();
  const supplied = { ...intent('fixture_a', 'fixture_key', 2), key: 'ignored_key', upstream_key: 'ignored_upstream_key' };
  const row = store.beginSend(supplied);
  assert.equal(row.key, 'fixture_key#2');
  assert.equal(row.upstream_key, 'fixture_a:fixture_key#2');
  assert.deepEqual(store.beginSend({ ...supplied, key: 'another_ignored_key' }), row);
  assert.deepEqual(store.send('fixture_a', 'fixture_key'), [row]);
});

test('contract updateSend ignores changed immutable fields while applying mutable fields', t => {
  const { open } = fixture(t); const store = open();
  const original = store.beginSend(intent());
  const immutable = {
    endpoint_id: 'fixture_b', key: 'ignored_key', caller_key: 'ignored_caller', part_index: 99,
    upstream_key: 'ignored_upstream_key', payload_hash: 'ignored_hash', payload: 'ignored_payload',
    action: 'ignored_action', thread_id: 'wxid_fixture_ignored', created_at: '2026-02-01T00:00:00.000Z',
  };
  store.updateSend(original.endpoint_id, original.key, immutable);
  assert.deepEqual(store.send('fixture_a', 'fixture_key'), [original]);
  store.updateSend(original.endpoint_id, original.key, { ...immutable, state: 'inflight', native_send_id: 'fixture_send' });
  assert.deepEqual(store.send('fixture_a', 'fixture_key'), [{ ...original, state: 'inflight', native_send_id: 'fixture_send' }]);
  assert.deepEqual(store.send('fixture_b', 'ignored_caller'), []);
});

test('contract POST claims persist unknown before IO and repeats always return stored state', t => {
  const { open } = fixture(t); let store = open();
  store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
  const id = store.pending('fixture_a', 10)[0].id;
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'claimed');
  assert.equal(store.claimPost('fixture_a', id, 'different').state, 'unknown');
  store.close(); store = open();
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'unknown');
  store.settlePost('fixture_a', id, 'accepted');
  store.settlePost('fixture_a', id, 'failed');
  assert.equal(store.claimPost('fixture_a', id, 'different').state, 'accepted');
  assert.equal(store.claimPost('fixture_b', 100, 'fixture_hash').state, 'claimed');
  store.settlePost('fixture_b', 100, 'failed');
  assert.equal(store.claimPost('fixture_b', 100, 'fixture_hash').state, 'failed');
});

test('contract only reclaims not_sent POST claims with unchanged payload, including across restart', t => {
  const { open } = fixture(t); let store = open();
  store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
  const id = store.pending('fixture_a', 10)[0].id;
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'claimed');
  store.settlePost('fixture_a', id, 'not_sent');
  store.close(); store = open();
  assert.equal(store.claimPost('fixture_a', id, 'changed_hash').state, 'not_sent');
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'claimed');
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'unknown');
  store.settlePost('fixture_a', id, 'accepted');
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'accepted');
});

test('contract purge honors message TTL and retains all unfinished sends and POST claims', t => {
  const { open, sql } = fixture(t); const store = open({ messageRetentionDays: 1 });
  const mapped = store.message(binding.accountId, 'fixture_message');
  assert.equal(mapped.expires_at, '2026-01-02T00:00:00.000Z');
  const states = ['prepared', 'queued', 'submitting', 'inflight', 'needs_review', 'accepted', 'failed', 'cancelled'];
  for (const state of states) store.beginSend({ ...intent('fixture_a', state), state, expires_at: '2026-01-02T00:00:00.000Z' });
  store.acceptEvent('fixture_consumer', event('1'), [delivery(), delivery('fixture_b')]);
  const a = store.pending('fixture_a', 10)[0].id; const b = store.pending('fixture_b', 10)[0].id;
  store.claimPost('fixture_a', a, 'fixture_hash'); store.claimPost('fixture_b', b, 'fixture_hash');
  store.settlePost('fixture_b', b, 'failed');
  store.settleDelivery(a, 'failed'); store.settleDelivery(b, 'failed');
  const result = store.purgeExpired('2026-03-01T00:00:00.000Z');
  assert.deepEqual(result, { messages: 1, outbox: 1, sendIntents: 3, postAttempts: 1 });
  assert.equal(store.nativeMessage(mapped.num), undefined);
  assert.deepEqual(store.sendIntents({ offset: 0, limit: 100 }).items.map(row => row.state).sort(), states.slice(0, 5).sort());
  assert.equal(store.claimPost('fixture_a', a, 'fixture_hash').state, 'unknown');
  store.acceptEvent('fixture_consumer', event('2'), [delivery('fixture_b')]);
  assert.ok(store.pending('fixture_b', 10)[0].id > b);
  sql(db => assert.equal(db.prepare('SELECT count(*) AS n FROM outbox WHERE id=?').get(a)?.n, 1));
});

test('contract panel queries filter and page ledgers; manual review never resends or changes intent', t => {
  const { open } = fixture(t); const store = open();
  for (let i = 0; i < 3; i++) {
    store.appendEndpointLog({ endpoint_id: 'fixture_a', at, kind: 'event', name: `fixture_${i}`, summary: 'fixture 100%', result: 'ok', detail: null, ms: 1, cursor: null, send_key: null });
    store.beginSend(intent('fixture_a', `fixture_${i}`));
  }
  const page = store.endpointLogs('fixture_a', { offset: 1, limit: 1, q: '100%', kind: 'event', result: 'ok' });
  assert.equal(page.total, 3); assert.equal(page.items[0].name, 'fixture_1');
  assert.equal(store.endpointLogs('fixture_b', { offset: 0, limit: 10 }).total, 0);
  assert.equal(store.sendIntents({ offset: 1, limit: 1, endpointId: 'fixture_a', state: 'prepared' }).items.length, 1);
  store.setConversation('wxid_fixture_alice', 'off');
  store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
  assert.deepEqual(store.conversations(), [{ native: 'wxid_fixture_alice', forward: 'off', last_inbound_at: at }]);
  store.reviewSend('fixture_a', 'fixture_0', 'sent');
  assert.equal(store.sendReview('fixture_a', 'fixture_0')?.resolution, 'sent');
  assert.equal(store.sendReviews({ offset: 0, limit: 1 }).total, 1);
  assert.equal(store.send('fixture_a', 'fixture_0')[0].state, 'prepared');
});

test('contract dead-owner lock recovery preserves durable state', t => {
  const { open, path } = fixture(t); const initial = open(); initial.close();
  const url = new URL('../src/store/contract-store.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { ContractStore } from ${JSON.stringify(url)};
    const store = new ContractStore({ path: ${JSON.stringify(path)} });
    store.peer('user', 'wxid_fixture_alice');
    process.exit(0);
  `], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(open().nativePeer('user', 1674053189)?.native, 'wxid_fixture_alice');
});

test('contract late cursor failure rolls back evictions, drop counters and new rows', t => {
  const { open, sql } = fixture(t);
  let store = open();
  const bytes = Buffer.byteLength(JSON.stringify(delivery().event));
  store.setEndpointOutbox('fixture_a', { limitBytes: bytes });
  store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
  const before = store.pending('fixture_a', 10);
  store.close();
  sql(db => db.exec(`CREATE TRIGGER fixture_refuse_cursor BEFORE UPDATE ON cursor
    BEGIN SELECT RAISE(ABORT, 'fixture cursor failure'); END`));
  store = open({ endpoints: { fixture_a: { limitBytes: bytes } } });
  assert.throws(() => store.acceptEvent('fixture_consumer', event('2'), [delivery(), delivery('fixture_b')]), /fixture cursor failure/);
  assert.deepEqual(store.pending('fixture_a', 10), before);
  assert.equal(store.pending('fixture_b', 10).length, 0);
  assert.equal(store.outboxDropped('fixture_a'), 0);
  assert.equal(store.cursor('fixture_consumer').persisted, '1');
});

test('contract nested savepoint rollback preserves surrounding transaction work', t => {
  const { open } = fixture(t); const store = open();
  store.transaction(() => {
    store.peer('user', 'wxid_fixture_keep');
    assert.throws(() => store.transaction(() => {
      store.peer('user', 'wxid_fixture_discard');
      store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
      throw new Error('fixture inner rollback');
    }), /fixture inner rollback/);
    store.message(binding.accountId, 'fixture_keep');
  });
  assert.ok(store.nativePeer('user', candidatePeerNumber('user', 'wxid_fixture_keep')));
  assert.equal(store.nativePeer('user', candidatePeerNumber('user', 'wxid_fixture_discard')), undefined);
  assert.equal(store.pending('fixture_a', 10).length, 0);
  assert.ok(store.nativeMessage(candidateMessageNumber(binding.accountId, 'fixture_keep')));
});

test('contract outbox IDs are never reused while an unknown POST survives eviction', t => {
  const { open } = fixture(t); const store = open();
  const bytes = Buffer.byteLength(JSON.stringify(delivery().event));
  store.setEndpointOutbox('fixture_a', { limitBytes: bytes });
  store.acceptEvent('fixture_consumer', event('1'), [delivery()]);
  const id = store.pending('fixture_a', 10)[0].id;
  store.claimPost('fixture_a', id, 'fixture_hash');
  store.acceptEvent('fixture_consumer', event('2'), [delivery()]);
  const nextId = store.pending('fixture_a', 10)[0].id;
  assert.ok(nextId > id);
  assert.equal(store.claimPost('fixture_a', nextId, 'fixture_hash').state, 'claimed');
  assert.equal(store.claimPost('fixture_a', id, 'fixture_hash').state, 'unknown');
});

test('contract message retention defaults to 30 days from first sight and enrichment does not extend it', t => {
  const { open } = fixture(t); let now = Date.parse(at);
  const store = open({ now: () => now });
  const first = store.message(binding.accountId, 'fixture_message');
  assert.equal(first.expires_at, '2026-01-31T00:00:00.000Z');
  now += 29 * 86400000;
  store.setMessageRetentionDays(365);
  const enriched = store.message(binding.accountId, 'fixture_message', { serverId: '90071992547409939999', threadId: 'wxid_fixture_alice' });
  assert.equal(enriched.expires_at, first.expires_at);
  assert.equal(enriched.first_seen, first.first_seen);
  assert.equal(enriched.server_id, '90071992547409939999');
  assert.equal(store.purgeExpired(Date.parse(first.expires_at) - 1).messages, 0);
  assert.equal(store.purgeExpired(first.expires_at).messages, 1);
});

test('contract partial event eviction remains visible in its delivery ledger after remaining part settles', t => {
  const { open } = fixture(t); const store = open();
  const bytes = Buffer.byteLength(JSON.stringify(delivery().event));
  store.setEndpointOutbox('fixture_a', { limitBytes: bytes });
  store.acceptEvent('fixture_consumer', event('1'), [delivery('fixture_a', 0), delivery('fixture_a', 1)]);
  assert.equal(store.pending('fixture_a', 10).length, 1);
  assert.equal(store.deliveries(binding.accountId, 'fixture_message_1')[0].state, 'dropped');
  store.settleDelivery(store.pending('fixture_a', 10)[0].id, 'delivered');
  assert.equal(store.deliveries(binding.accountId, 'fixture_message_1')[0].state, 'dropped');
});

test('contract simultaneous stale-lock recoverers yield exactly one owner', t => {
  const { open, path } = fixture(t); open().close();
  writeFileSync(`${path}.lock`, '', { mode: 0o600 });
  const url = new URL('../src/store/contract-store.ts', import.meta.url).href;
  const source = `
    import { ContractStore } from ${JSON.stringify(url)};
    let store;
    process.on('message', message => {
      if (message === 'go') {
        try { store = new ContractStore({ path: ${JSON.stringify(path)} }); process.send('owned'); }
        catch (error) { process.send(error.code); }
      } else { store?.close(); process.exit(); }
    });
    process.send('ready');
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    const children = [0, 1].map(() => spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(source)}],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }));
    let ready = 0; const results = [];
    for (const child of children) child.on('message', value => {
      if (value === 'ready') { if (++ready === 2) children.forEach(c => c.send('go')); }
      else { results.push(value); if (results.length === 2) {
        console.log(JSON.stringify(results)); children.forEach(c => c.send('close'));
      } }
    });
  `], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).sort(), ['owned', 'store_locked']);
});

test('contract findMessage looks up without allocating', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'find-message-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ContractStore({ path: join(dir, 'store.sqlite') });
  t.after(() => store.close());
  assert.equal(store.findMessage('fixture_account', { native: 'fixture_missing' }), undefined);
  const row = store.transaction(() => store.message('fixture_account', 'fixture_message', { serverId: '9007199254740993', threadId: 'fixture_room@chatroom' }));
  assert.equal(store.findMessage('fixture_account', { native: 'fixture_message' })?.num, row.num);
  assert.equal(store.findMessage('fixture_account', { threadId: 'fixture_room@chatroom', serverId: '9007199254740993' })?.num, row.num);
  assert.equal(store.findMessage('fixture_account', { threadId: 'fixture_room@chatroom', serverId: '1' }), undefined);
  assert.equal(store.nativeMessage(row.num + 1), undefined);
});
