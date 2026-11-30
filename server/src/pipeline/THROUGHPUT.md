# Restart intake benchmark (2026-11-30)

Fake upstream only; Node 24.22.3, file-backed SQLite, 3000 queued SSE events,
120 catchup message.committed events, deterministic 10 ms added ACK latency.
The first message follows 1000 metadata events; the rest mixes metadata,
group, operation, contacts, send, job and sync events. The real native client,
converter and store are used. Native requests include message/contact reads.

| Measurement | Original intake | Final intake |
| --- | ---: | ---: |
| Drain elapsed | 116825 ms | 7750 ms |
| Non-message events / elapsed second | 25 | 372 |
| First message committed to endpoint queue | 51625 ms | 758 ms |
| ACK calls | 3000 | 114 |
| Cumulative ACK time | 33927 ms | 1383 ms |
| prepare calls | 1063 | 120 |
| Cumulative prepare time | 187 ms | 306 ms |
| Native HTTP requests | 3243 | 357 |

An additional test uses real HTTP POST endpoint delivery: a message behind
1000 metadata events reached the fake backend in **587 ms**.
Timings are machine/load dependent, not a production-account measurement.

ACK waits alone consumed 33.9 seconds in the baseline. Preparation was below
0.2 seconds: native reads/conversion were not the dominant cost for this mix.
An intermediate ACK-only batching run still drained about 40 events/s here,
showing that individual durable SQLite cursor writes also mattered. The final
change coalesces cursor-only events and avoids pointless per-endpoint policy
writes/conversion; it keeps the existing message transaction intact.

The stream batches at 100 events or 25 ms, including an idle tail. Those are
internal scheduling constants, not new queue/timeout/retry policy. Consecutive
events without store effects beyond their cursor persist their final cursor
once. Every message/update/recall/friend-request flushes that batch first and
is processed immediately. ACK is serialized, always uses a committed cursor,
and is recorded locally only after upstream success. Reconnect still repairs
the persisted/ACK gap before reading SSE; cursor-expired behavior is unchanged.
An abort cancels the outstanding stream read before closing its iterator.

Runtime identity refresh, delivery reconciliation and panel activity wiring
are unchanged: this fixture does not measure account-refresh or panel costs,
so no production conclusion about those paths is claimed. No contract/design
deviations; no changes to contracts, config, schema, native port or web code.

## Reproduction and checks

From `server/`, final benchmark: `node --test test/intake-throughput.test.ts`.
To run the original intake with the same fixture:

```sh
git show 9719e8d:server/src/pipeline/intake.ts > src/pipeline/intake-baseline.ts
INTAKE_BASELINE=1 INTAKE_IMPLEMENTATION=../src/pipeline/intake-baseline.ts node --test test/intake-throughput.test.ts
rm src/pipeline/intake-baseline.ts
```

EXECUTED: `npm ci && npm run typecheck && npm run check && npm test`.
Config parity 146/146, observables 42/42; syntax/whitespace passed;
**253 tests passed, 0 failed** (9717 ms). New reliability tests cover idle tail,
failed ACK recovery, failed-message replay, and real fake-backend delivery.

EXECUTED in `web/`: `npm ci && npx tsc --noEmit && npx vite build`, passed.
Existing install output reports one high severity dependency advisory; Vite
reports its bundle-size warning. No dependency changes were made.

NOT RUN: isolated container smoke. Docker's API socket returned permission
denied even outside the command sandbox; no container build/run was possible.
No real daemon, account login or real message was used.
