# A2 integration and research

## Integration surface

- `ContractNative` in `native/port.ts` implements all NativePort methods through the existing NativeClient transport. Send omissions become null, empty member cards remain intact. Login always generates a fresh key. NativeMediaError carries the contract NativeMediaFailure. Pass configured `mediaBackoffMs` to retry media-transfer queue admission; absent configuration leaves the typed backoff decision to the caller. Sends are never automatically retried.
- `Intake` takes ContractStore, NativePort, the contract EventConverter, an endpoint config getter, an abortable stream adapter, configured reconnect delays, newest-cursor reader and optional log/client-count callbacks. Use `stream: (after, signal, connected) => native.watch(after, signal, connected)`, `newestCursor: () => native.newestCursor()`. Supply a stable database identifier as dbId; consumer is `onebot-<dbId>`.
- `start()` returns the lifetime promise; run it in the background. `stop()` aborts the stream and awaits shutdown. `skipToLatest()` stops, logs the old/new cursor range via the injected logger, persists/ACKs the newest cursor and resumes. Wire the logger to the gateway's structured log sink.
- `startEndpointDelivery` creates one independent endpoint transport and outbox loop. Pass ActionDispatcher, self ID and status callback. `defaultMaxPayloadBytes` must be calculated by the coordinator from the upstream upload limits for the zero config value. Close endpoint deliveries before closing the store. Each config update recreates affected transport instances; intake reads current endpoint configs on each event.
- HTTP POST persists a claim before IO. Unknown claims after restart are settled unknown without HTTP IO. Only a definitive connection-stage failure before a fresh TCP connection is established becomes not_sent, leaving the outbox pending and authorizing a later claim with the same hash. Response bodies never execute quick operations. WS rows settle after a successful write callback (application receipt is not provable in OneBot v11); disconnection retains pending rows.
- Prototype runtime/index and old callers remain wired as before. Existing transport changes are opt-in under contractMode, except allowQueryToken defaults to the old behavior when absent.

## Snapshot

`intake.snapshot()` returns a fresh read-only view, suitable for polling:

```ts
{
  pipeline: 'running' | 'backpressure' | 'cursor_expired' | 'identity_mismatch' | 'paused',
  healthy: boolean,
  cursor: { current: string, acked: string, newest: string },
  stream: { state: 'connected' | 'reconnecting', connectedAt: string,
    reconnects24h: number, lastEventAt: string },
  endpoints: [{ id: string, pending: number, bytes: number, limitBytes: number,
    dropped: number, connectedClients: number }]
}
```

Pipeline/stream names follow panel Account; outbox fields follow endpoint queue semantics. Snapshot newest means latest observed cursor (including explicit skip), not an extra synchronous upstream request. Stream connected is set by the successful SSE response callback, including idle streams; failures transition to reconnecting. reconnects24h counts reconnects in a rolling 24h window within this process. backpressure is allowed by the panel type but never used to hold upstream ACK. Dropped counts remain durable in ContractStore.

## Read-only v3.2.1 research

All references below are under `packages/native-client-rust/crates/wechat-core/src/` at tag v3.2.1, read from Git objects.

1. **Origins:** besides live, production paths use catchup and local_send. `push.rs:305-309` chooses live only when history-caught-up exists, otherwise catchup; initial push drain also uses catchup at line 147. `runtime.rs:2231-2237` preserves the staged batch origin with catchup fallback during recovery. `sync_projection.rs:1221,1333` emits committed with that origin, while lines 1833 and 3951 emit local_send/outgoing. Thus catchup can contain previously unseen messages accumulated while disconnected; local_send represents newly sent local messages. Neither origin alone proves a duplicate. Intake passes all origins to the converter for endpoint policy; updated never fans out another push. Streaming voice commits after bounded deferral and may update later (`sync_projection.rs:1286`, tests at 4361-4497); no intake freshness cutoff was added.
2. **Group changes:** `incoming_groups.rs:251-265` emits groupId, origin, source, membersRefreshed, announcementRefreshed and partial projection, without member IDs or an additions/removals diff. `metadata.rs:719,735` likewise reports refresh/partial projection. `groups.rs:924` mutation events contain action/operation/receipt information, not a canonical observed membership diff. Do not synthesize standard member notices from these hints.
3. **Friend requests have an event:** `contact_requests.rs:1597-1603` emits friend_request.updated with requestId/source=remote_sync; lines 1392-1401 emit it for contact_sync attention changes; lines 1329-1334 emit it after request mutations. Query contact-requests/{id} for current version/actionability, or list for startup reconciliation. Periodic polling is not necessary merely to detect changes. The frozen KnownNativeEvent union does not include friend_request.updated, so intake currently follows its unknown-kind rule and advances/ACKs it. Coordinator should extend the shared event contract and B converter together for request.friend delivery; this worker did not invent a private event variant or add polling without a wire decision.

## Validation and limits

Tests use only fake-agent-wechat plus fake converter/dispatcher and loopback HTTP/WS backends. Targeted coverage: commit-before-ACK, reopen after commit/ACK crash, disabled keep/skip, unknown events, updated suppression, expired cursor/explicit skip, drop_oldest without blocking another endpoint or ACK, HMAC POST/no quick operation, durable unknown POST claim after restart, independent forward WS delivery/endpoint invocation identity, reverse reconnect without replaying calls, send normalization/empty cards/fresh login keys, typed media errors and configured backoff.

Container smoke was not run in this task; packaging/runtime entrypoints were not changed. No real daemon was contacted. Contract limitations above are reported for integration; no shared contracts, store, actions, inbound, panel, config or web source was edited.

Executed on Node 24.22.3:

- Server: npm ci; npm run typecheck; npm run check; npm test. Config parity 146/146 keys, observables 42/42, mismatches 0; syntax and whitespace checks passed; 239 tests passed, 0 failed/cancelled/skipped.
- Final focused pipeline suite: 8 passed, 0 failed/cancelled/skipped, followed by strict typecheck. It includes configured media retry admission and final identity/stream/policy initialization.
- Web baseline: npm ci; npx tsc --noEmit; npx vite build passed (1.82 s). npm reported one existing high severity dependency advisory and Vite reported the existing large chunk warning; dependencies were not changed.
- Sandbox initially blocked loopback listeners and esbuild spawning; required checks were rerun successfully outside it. Git writes likewise used authorized escalation for the worktree index.

Implementation commits: 89d93a5 (NativePort), 4a6ae55 (intake/delivery/tests), ae23a34 (resource path, accurate SSE state, initial outbox policy). The following documentation commit records this report. No push or merge.

## Review fixes

Merged current dev in 979971b before applying review fixes. Intake now calls onCommitted(endpointIds) immediately after its transaction commits, before ACK, without awaiting backend IO. Wire it to the matching endpoint runtime's flush() (observe rejected promises in the caller's error sink); delivery coalesces notifications received while a flush is in flight and drains further batches immediately. The reconnect interval remains the retry path.

POST uses a fresh non-pooled Node HTTP/HTTPS socket, preserving connection-stage evidence. ECONNREFUSED, ENOTFOUND, EAI_AGAIN, ENETUNREACH and EHOSTUNREACH before connect settle the claim not_sent and leave its row pending, stopping that round. ContractStore may reclaim only not_sent with the same payload hash, persisting unknown again before any network operation. A timeout, disconnect after connect, TLS error or non-2xx response never authorizes another POST; post bodies and upstream error messages are never logged.

prepare failures with 404/410 or message_recalled now log intake_resource_gone with cursor/code and commit an empty fan-out, followed by ACK. Network/timeout/5xx failures still propagate to the consume retry path. The consume catch emits intake_error with safe code and 1-based attempt, including cursor-expired/identity-mismatch terminal failures.

Additional tests run the real TextEventConverter with fake-agent-wechat and prove delivery within 2 seconds despite a 60-second retry interval, including another commit during an in-flight POST. They also cover connection-refused accumulation/restart/recovery, not_sent hash-bound reclaim, no retry after timeout/disconnect/non-2xx, gone-resource advancement, transient cursor preservation and error log attempts.

Review validation: npm ci && npm run typecheck && npm run check && npm test passed on Node 24.22.3; 275 tests, 275 passed, 0 failed/cancelled/skipped (21.34 s). Config parity remains 146/146, observables 42/42, mismatches 0; syntax/whitespace checks passed. Targeted pipeline/store suite before the final additional timeout/concurrent-notification assertions passed 36/36. No web files changed; container smoke was not run.
