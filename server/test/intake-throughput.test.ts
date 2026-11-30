import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContractStore } from '../src/store/contract-store.ts';
import { ContractNative } from '../src/native/port.ts';
import { NativeClient } from '../src/native/client.ts';
import { TextEventConverter } from '../src/inbound/converter.ts';
const { Intake } = await import(process.env.INTAKE_IMPLEMENTATION ?? '../src/pipeline/intake.ts');
import { createFakeAgentWechat } from './support/fake-agent-wechat/index.ts';
import { endpoint, message } from './support/onebot/fakes.ts';

test('restart backlog: 3000 mixed events, durable ACK and immediate message delivery', { timeout: 240_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-throughput-'));
  const store = new ContractStore({ path: join(dir, 'store.sqlite') });
  const upstream = await createFakeAgentWechat({ eventLogLimit: 5000 });
  const native = new ContractNative(new NativeClient(upstream));
  const ep = { ...endpoint(), enabled: true, name: 'Fixture', outbox: { maxMB: 16, onFull: 'drop_oldest' as const, whileDisabled: 'skip' as const } };
  const converter = new TextEventConverter(native, store, { serverId: 'fixture_server', accountId: upstream.accountId, ownUsername: 'wxid_fixture_self' });
  const messages = new Set(Array.from({ length: 120 }, (_, i) => 1001 + Math.floor(i * 1999 / 119)));
  const mix = ['metadata.changed', 'metadata.changed', 'metadata.changed', 'group.updated', 'group.updated', 'operation.updated', 'contacts.updated', 'send.updated', 'job.updated', 'sync.progress'];
  for (let i = 1; i <= 3000; i++) {
    if (messages.has(i)) upstream.control.commitMessage(message({ id: 'fixture_message_' + i, accountId: upstream.accountId }), 'catchup');
    else upstream.control.emit(i <= 1000 ? 'metadata.changed' : mix[i % mix.length], {});
  }
  let ackCalls = 0, ackMs = 0, prepareMs = 0, prepares = 0, firstMessageMs = 0;
  const drained = Promise.withResolvers<void>();
  const ack = native.ack.bind(native), prepare = converter.prepare.bind(converter);
  native.ack = async (consumer, request) => {
    const at = performance.now();
    assert.ok(BigInt(request.cursor) <= BigInt(store.cursor(consumer).persisted));
    await delay(10); // Controlled fake upstream RTT, identical before and after.
    const response = await ack(consumer, request);
    ackCalls++; ackMs += performance.now() - at;
    if (request.cursor === '3000') drained.resolve();
    return response;
  };
  converter.prepare = async event => { const at = performance.now(); prepares++; const result = await prepare(event); prepareMs += performance.now() - at; return result; };
  const start = performance.now();
  const intake = new Intake({ dbId: 'throughput', store, native, converter, endpoints: () => [ep], newestCursor: () => native.newestCursor(),
    stream: (after, signal, connected) => native.watch(after, signal, connected), reconnectBackoffMs: [10],
    log: (code, detail) => drained.reject(new Error(JSON.stringify({ code, detail }))),
    onCommitted: ids => { if (ids.length && !firstMessageMs) firstMessageMs = performance.now() - start; } });
  t.after(async () => { await intake.stop(); await upstream.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  void intake.start();
  await drained.promise;
  const elapsedMs = performance.now() - start;
  await intake.stop();
  assert.equal(store.pending(ep.id, 200).length, 120);
  assert.equal(store.cursor(intake.consumer).acked, '3000');
  t.diagnostic(JSON.stringify({ elapsedMs: Math.round(elapsedMs), nonMessagePerSecond: Math.round(2880 / elapsedMs * 1000), firstMessageMs: Math.round(firstMessageMs), ackCalls, ackMs: Math.round(ackMs), prepares, prepareMs: Math.round(prepareMs), nativeRequests: upstream.requests.length }));
  // Keep this as a regression smoke benchmark, with headroom for parallel CI contention.
  if (!process.env.INTAKE_BASELINE) {
    assert.ok(2880 / elapsedMs * 1000 >= 20, 'backlog drains even on a loaded CI runner');
    assert.ok(firstMessageMs > 0 && firstMessageMs < 60_000, 'first message arrives within a generous CI budget');
  }
});
