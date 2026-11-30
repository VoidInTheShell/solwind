# C1 backend handover

Entry point: `startPanel(options)` in `server.ts`. This module is additive; the prototype entry point and runtime are untouched. All tests use synthetic fakes; no real daemon, login, or message was contacted. No frontend source was edited. Merged dev once before implementing, as requested; later dev changes remain for the coordinator to merge.

## Route checklist

Implemented (contract shapes/statuses):

- Session: GET session; POST bootstrap, login, logout, password.
- Overview/client: GET overview, client, client/login/qr, client/avatar; POST client/login, connect, disconnect, logout, restart, skip-to-latest, login/refresh, login/cancel.
- Endpoints: GET collection/editor/logs; POST create; PATCH editor/enabled; DELETE with revision.
- Settings: GET/PATCH config; POST config/apply; GET about.
- Chats: GET filtered/searched/sorted/paged collection; PATCH forward override; POST sync contacts and groups.
- Logs: GET filtered/searched/paged recent logs; GET logs/stream.
- Debug: GET actions; POST invoke/upload; GET debug/stream.
- State: GET state/stream.
- Static: GET/HEAD assets and SPA fallback on same listener; default root is repository web/dist.

Deferred by task: messages, sends, media token serving and frontend wiring. ID import/export routes are absent. No request accepts `confirm: true`.

## Integration requirements

Construct ConfigStore with a new data directory, optional observables and an onApply callback; the latter receives hot settings with restart-only fields retained at boot values. PATCH saves separately from POST apply. Endpoint mutations invoke onApply automatically. Pending restart values never advance effectiveRevision. ConfigStore imports the read-only schema at runtime, so packaging must include web/src/lib/config-schema.ts.

Inject NativePort, ActionDispatcher, PanelStorePort plus StorePort.peer, metrics, needsReview, endpointRuntime and ClientRuntime. ClientRuntime supplies the event-derived ClientState, daemon restart, cursor skip/fencing/logging and avatar bytes; NativePort has no restart/skip/avatar method. Populate daemon/account fields from runtime, including unknown account and paused pipeline when daemon is unavailable; headless mode must omit managed-process fields. No unreleased storage route is requested. The runtime owns durable login intent/identity fencing where applicable; PanelClient retains the active attempt ID in memory and refreshes its status through NativePort.

Use one UpstreamCallRecorder: wrap the NativePort supplied to the dispatcher with traceNativePort(native, recorder), and pass recorder to startPanel. Invocation returns a OneBot response (including failed responses over HTTP 200), selected panel/endpoint identity, timing and recorded upstream calls. Without the shared wrapper, upstream call arrays are empty. The catalog describes contract actions; coordinator should reconcile its implemented flags with the exact dispatcher implementation before exposing unfinished actions.

Publish event-derived state through returned streams.state, sanitized gateway log records through streams.log, and activity through streams.activity. No second native intake/ACK consumer is created. Only debug subscribers collect activity, newest 300 retained; reconnect replays actual retained rows after ready. Log history is a process-local recent ring (3000 records), not a durable log store. Debug payloads and log text must be sanitized by the producing runtime; config/auth secrets are never returned in config DTOs.

State streams get an overview snapshot at connection and after successful panel mutations; spontaneous daemon/account/login/endpoint/send/status/metric changes require the runtime producer hooks. Cookie invalidation closes streams on the next event/heartbeat; idle sessions do not become immortal through SSE. Slow log/debug consumers get dropped counts; state overflow closes for a fresh snapshot reconnect.

Fresh auth lives under the new panel namespace, avoiding prototype manager/auth.json and bootstrap files. Use the returned auth.bootstrapPath to locate the bootstrap token. publicOrigin is an explicitly trusted exact origin for reverse-proxy deployments; forwarded headers never authorize requests or set cookie security. HTTPS publicOrigin enables Secure cookies. Every authenticated mutation requires both Origin and X-CSRF-Token; all API reads require cookie except session.

## Contract gaps / frontend notes

- NativePort has no avatar, supervisor restart or skip-to-latest method: ClientRuntime is an integration seam, not an alternative HTTP contract.
- LoginAttempt has a single frontend step and Session; NativeOperation.result remains unknown. Adapter reads qrGeneration/expiresAt from that result; failed/cancelled/expired/rejected attempts map to expired. There is no dedicated login-operation failure DTO.
- Chats sync launches both native operations but the contract has only one operationId; response uses contacts ID, while group completion must arrive through upstream activity. No sync-status panel route exists.
- Chat in24h has no read-model method: optional chatRuntime supplies it; defaults to zero until wired. Group members/myRole are optional and omitted, rather than inventing values. Store.peer persists numeric IDs and collision resolution; never compute an unpersisted display number.
- Endpoint logs accept the contract filters/pagination; the storage port lacks sort/order. It controls their ordering. Historical gateway logs likewise lack a durable contract port.
- Frontend must retain messages/sends/media mock scope, explain upload maxBytes=0 as following upstream and endpoint maxPayloadBytes=0 as auto, label paused/unknown states, and implement its own two-step destructive confirmation.
- Existing contract uses wechat_get_send_status, while some newer explanatory docs say get_wechat_send_status; catalog follows ActionMap, without inventing aliases.

## Evidence

- Required server chain: npm ci; npm run typecheck; npm run check; npm test. Final full run: 220 passed, 0 failed. Config parity: 146/146 keys, tree 146, observables 42/42, mismatches 0; syntax/whitespace checks passed.
- Frozen frontend check (source untouched): npm ci; npx tsc --noEmit; npx vite build passed (1816 modules). Existing audit reported one high vulnerability and Vite warned about bundle size; dependencies were not changed.
- HTTP integration verifies static index, extensionless SPA fallback, JS HEAD/length and missing asset 404 on the same port. SSE tests read ready and subsequent live frames on all three authenticated streams. Unit probes exercise debug retention/backpressure/drop count and expired-session disconnect.
- Loopback listeners and esbuild require running outside this environment's restricted sandbox; initial EPERM runs are not implementation failures. No container packaging smoke executed: this change does not rewire the runnable prototype or its image.
- Commits: a34b988 (inherited schema store); d5fea0f (merge current dev); 8254637 (hot/restart correction and no invented upload caps); cdc4667 (contract backend, sessions, routes, streams and fake tests); evidence addendum follows.

Final static probe against the actual Vite web/dist (default root, inert dependencies): index=200, generated JS asset=200 with JavaScript MIME. Final full server run: 220 tests passed, zero failures. Working tree had no uncommitted source after the implementation commit.
