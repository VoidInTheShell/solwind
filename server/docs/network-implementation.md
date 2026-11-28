# Canonical settings and independent OneBot network runtime

This implementation follows this project's `docs/management-contract.md` and reuses only this project's pre-existing transport code. No SnowLuma source, assets or native components were copied. All tests use local synthetic HTTP/SSE/WS and private temporary databases; no live WeChat account, login or message send was exercised.

## Public exports and integration

### `src/settings.js`

- `createDefaultSettings({dataRoot?, allowEphemeralPorts?} = {})` returns a new complete version-1 desired settings object. `defaultSettings` is an alias.
- `validateSettings(input = {}, {dataRoot?, allowEphemeralPorts = false} = {})` is synchronous, has no filesystem/network writes, does no secret merge, and returns a new normalized object. It rejects unknown fields and invalid types rather than silently accepting phantom options. Absent fields receive documented defaults; invalid supplied values are not clamped/coerced into success.
- `settingsToGateway(input, {dataRoot?, allowEphemeralPorts = false} = {})` validates and maps canonical settings to the object expected by `startGateway`. Pass the **same dataRoot** used for configuration validation/persistence. Native token and selected opaque account ID must be nonempty to map/start, but may be empty in setup-state settings.
- `validateNetworks(networks = {}, {allowEphemeralPorts = false} = {})` validates/copies all four network arrays and checks cross-kind stable IDs, names and listener binding collisions.
- `SettingsValidationError` has fixed safe message `Invalid settings`, `code: 'invalid_settings'`, and `fields: [fieldPath]`. It never includes supplied values, tokens or unsafe URLs.
- `NETWORK_LIMITS` exposes the fixed diagnostic bounds below.
- `validateEndpoint(value, {websocket = false, allowEmpty = false, field = 'url'} = {})` validates an outbound URL without effects.

Relative database paths resolve under `dataRoot` (default current working directory). The default `./data/gateway.sqlite` therefore becomes `<dataRoot>/data/gateway.sqlite`, **not** `<dataRoot>/gateway.sqlite`. Normalized settings contain the absolute resolved path. Lexical escape/root-as-file is rejected; existing `Store` acquisition additionally refuses symlinked parent/DB/lock/sidecars, enforces private ownership/permissions, and provides one process per DB. This pure schema validator does not replace Store's acquisition-time path checks.

Example for an isolated test (production omits `allowEphemeralPorts` and uses a stable nonzero port):

```js
import { validateSettings, settingsToGateway } from './src/settings.js';
import { startGateway } from './src/gateway.js';

const settings = validateSettings({
  native: { url: fixture.url, token: fixture.token, accountId: fixture.accountId },
  gateway: { databasePath: 'gateway.sqlite' },
  onebot: { networks: { httpServers: [{
    id: 'local-consumer', name: 'Local consumer', enabled: true,
    host: '127.0.0.1', port: 0, path: '/bot', accessToken: fixture.onebotToken,
    messageFormat: 'array', enableWebSocket: true,
  }] } },
}, { dataRoot: temporaryRoot, allowEphemeralPorts: true });
const gateway = await startGateway(settingsToGateway(settings, {
  dataRoot: temporaryRoot, allowEphemeralPorts: true,
}));
```

Secret redaction/preservation/explicit optional clearing, env-source locks, revisions, persisted settings and browser administration belong to the manager, not these exports. Supplied empty secrets are **not merged** in this validator; the manager must merge its redacted DTO before validation. No environment variables are read for canonical settings or manufactured into desired state.

### `src/network-group.js`

`startNetworkGroup({config, dispatch, selfId, status, log?, signal?, store?})` accepts `config: {networks, heartbeatMs}` and returns:

- `address()` — first actual listener's Node address object, or `null` for empty/reverse-only/POST-only topology; never invents a listening port.
- `inspect()` — aggregate `{listening,inboundConnections,eventConnections,reverseState,activeActions,activeHttpRequests,configuredPostEndpoints,networks,limits,postAttempts?}`.
- `publish(event, {eventId} = {}) -> Promise<boolean>` — true after at least one enabled event-capable WS write callback or complete bounded successful HTTP 2xx response. It does not mean application ACK, all-client delivery, per-consumer replay, or recipient delivery.
- `close()` — idempotent; stops reconnect and heartbeat timers, aborts pending HTTP reports, releases listeners/sockets, and settles report ledger effects before returning.

Each inspected network has stable `id`, `name`, `type`, `configuredEnabled`, `state`, `messageFormat`, `authenticationConfigured`, `signatureConfigured`, optional actual `address`/`role`, and safe transport counters. URLs and token values are excluded. POST `state` is `configured` or `degraded`, never `connected`; `lastOutcome` is `never|pending|accepted|failed|unknown`, with safe `lastCode` and `lastAttemptAt`. `eventConnections` counts **actual open WS event sockets only**. `configuredPostEndpoints` counts enabled reporters separately and is not connectivity proof. `postAttempts` exposes cumulative ledger outcome counts only while storage remains open.

The complete topology is validated before acquisition. If any listener cannot bind, every resource acquired by that group is closed before a safe `network_start_failed` error (and safe `networkId`) is thrown. An aborted start returns `aborted`; an AbortSignal on an acquired group closes it. A reverse WS starts in connecting/reconnecting state rather than claiming that the remote handshake has already succeeded.

### `src/gateway.js` and legacy API

`startGateway(config, options)` retains its existing API. **Only when `config.networks` is provided** does it select the new group and `config.heartbeatMs`; otherwise it uses the original `config.transports` behavior. The original `loadConfig(env)` remains unchanged, including env secret-file semantics and legacy reverse-token fallback. Its headless shared HTTP/WS listener and existing tests remain compatible.

`settingsToGateway` maps native URL/token/account, resolved DB path, initial cursor, pending capacity, native request/send timeouts, monitor status interval, new network arrays and heartbeat. It does not implement auto-start or manager/system/login settings: manager owns those orchestration decisions. The existing gateway's identity/cursor/outbox/idempotency behavior is retained. Empty topology is valid, starts no OneBot listener, and does not discard pending events. `gateway.inspect()` contains the new group's safe transport inspection; `gateway.address()` may now legitimately be null for a canonical non-listener topology.

## Effective schema fields and bounds

| Group | Defaults / accepted values |
| --- | --- |
| Version | 1 only; omitted defaults to 1. |
| Native | URL `http://127.0.0.1:6174/`; setup token/account empty; request timeout10000/send30000 ms, each1..120000; opaque account ID<=256 UTF-8 bytes, no space/control/slash/backslash. |
| Native login | timeout180s, range30..900; computerName `WeChat Gateway`,1..100 UTF-8 bytes, no surrounding/control whitespace; qrRefreshMode auto/manual, default auto; maxRefreshes3, range0..3. These are forwarded by manager login handling, not networking. |
| Gateway | autoStart true; DB `./data/gateway.sqlite` constrained to root; maxPending10000, range1..100000; initialCursor null or decimal string1..19 digits; statusInterval15000ms, range1000..120000. Initial cursor only seeds a fresh zero cursor through existing gateway logic. |
| OneBot | heartbeat15000ms, range1000..120000; all four network arrays default empty, total<=32. |
| Network base | Required safe stable ID<=64 ASCII alphanumeric/dot/underscore/hyphen with alphanumeric first; name defaults ID, trimmed nonempty<=128 UTF-8 bytes; globally unique IDs and names across arrays; enabled true; messageFormat array/string, default array. |
| Credentials | Active inbound HTTP/WS listeners require >=16 printable nonspace ASCII chars; nonempty canonical secrets also require >=16, maximum4096. Empty optional outbound token is allowed; POST then **unsigned**, reverse WS then has no bearer. New topology never implicitly inherits an inbound token. |
| Listener | host127.0.0.1 (allow127.0.0.1/::1/0.0.0.0); HTTP default port5700, WS5701; production1..65535, explicit test option permits0; path `/`, bounded normalized pathname with no query/hash/dot traversal/encoded separators. Nonroot trailing slash is normalized away. |
| Binding conflicts | Enabled HTTP and WS listeners share one collision namespace; equal port+same host or wildcard overlap rejected, regardless of path; system management binding also checked. Disabled listeners do not reserve ports. Test port0 allocations do not collide. |
| HTTP listener | enableWebSocket false by default; no downstream SSE field. maxPayloadBytes262144, range1024..262144; caps inbound HTTP body and embedded WS frames. |
| WS listener | role Universal/Api/Event, default Universal; same maxPayloadBytes bounds. |
| Reverse WS | URL required only when enabled, ws only literal loopback else wss; role Universal/Api/Event; reconnect1000ms, range1000..30000; same frame cap. |
| HTTP event POST | URL required only when enabled, http only literal loopback else https; timeout5000ms, range100..120000; optional accessToken is signature secret, no bearer fallback or quick operations. |
| System | host127.0.0.1 and port5088; same bind allowlist/nonzero production port; logLevel debug/info/warn/error default info; logMaxEntries1000, range100..5000. Applied by manager, not OneBot transport. |

URL validation rejects credentials/query/hash, unsafe characters, traversal and encoded path separators **before** URL normalization. Literal plaintext loopback means `localhost`, `127.0.0.1`, or `[::1]`; alternate numeric spellings do not bypass the rule. HTTP POST and reverse WS never follow redirects and explicitly request TLS verification. No skip-verification, custom code, arbitrary CSS, generic filters, self-event projection, quick operations, replay-reset or database-cleanup switches are accepted.

## Endpoint routing, format and security

- HTTP actions: JSON envelope at the exact configured root, or action paths below it; GET parameters remain compatible with the existing transport. `/bot` and `/bot/` are the configured envelope root; `/bot/action` is an action; another prefix is 404.
- Embedded universal WS: configured base, `<base>/api` and `<base>/event`. Standalone `Universal` has the same routes; fixed `Api`/`Event` roles accept only the configured base. A WS-only listener does not execute HTTP actions.
- Disabled entries remain visible in inspection but acquire no resources. A pure HTTP action listener without embedded WS does not count as an event consumer.
- Canonical listeners reject raw/encoded path traversal and URL normalization tricks. Auth uses the existing constant-time hashed bearer/query comparison, strict duplicate/header precedence; browser Origin must match the exact observed local HTTP origin. Canonical Host must match the actual local socket address/port or loopback alias. No CORS grant is added. A custom external reverse-proxy Host is deliberately **not** accepted by canonical listener without an independently designed trusted-host configuration; a local TLS proxy must rewrite Host to the actual local upstream authority.
- `messageFormat:'string'` copies an event and replaces array `message` with its already escaped `raw_message` only on message/message_sent events. Persisted event, raw_message, metadata and action responses are unchanged. Gateway currently emits incoming live text only; `reportSelfMessage` remains unsupported.
- WS event sockets get the existing lifecycle connect event and periodic OneBot heartbeat/ping. **HTTP POST reports durable incoming events only, not generated lifecycle/heartbeat meta events.** Do not claim the WS heartbeat interval is a POST scheduling interval or expose a fake POST meta-event switch.
- Logs contain fixed safe codes only, never URLs, tokens, bodies, arbitrary upstream errors or request headers.

Fixed limits are 32 total named networks;32 inbound WS connections per network;128 TCP sockets and32 HTTP requests admitted across the canonical group;32 HTTP+WS dispatched actions globally and8 per socket;256KiB maximum inbound body/frame (per-network value may reduce it);1MiB WS send buffer and HTTP response bound;1s WS flush timeout;8 concurrent POSTs across the group and one per endpoint;64KiB POST response body;absolute configured POST timeout. No unbounded retry queue exists. Standalone POST embedding without a Store keeps at most100000 in-memory attempt fingerprints and fails closed at capacity rather than evicting/retrying old reports.

## Durable no-retry HTTP POST reporting

Coordinator explicitly authorized the minimal `src/store.js` extension to the existing SQLite DB. No separate sidecar is used and existing `Store.stats()` DTO semantics are unchanged.

- `claimEventPost(endpointId,eventId,payloadHash)` atomically records `unknown` **before network effects** and returns `{claimed,state}`. IDs and SHA256 hash are validated. It requires an existing pending outbox event for a new claim. A prior matching claim returns its existing state without granting another attempt; a mismatching payload hash throws safe `event_post_conflict`.
- `settleEventPost(endpointId,eventId,payloadHash,state)` can settle an unknown claim into accepted/failed/unknown. A settled result cannot be overwritten into a fresh retry. Explicit non-2xx rejection is failed; timeout, partial/lost response, cancellation or crash remains unknown. A successful bounded complete2xx is accepted, not application/recipient delivery.
- `eventPostStats()` returns `{accepted,failed,unknown}` counts, no identifiers/body/URL/token. Ledger records are not pruned when the outbox event is cleared.
- Gateway drain passes each durable outbox `item.id` as `publish(event,{eventId})`. Accepted claims can satisfy a later drain without POST. Failed/unknown claims never re-POST during periodic drain, apply stop/start or process restart. WS or another endpoint may still deliver the event. Disabled/no consumer cannot clear it.
- Stable endpoint ID remains the scope across URL/token/name changes. Changed formatting produces a payload mismatch and blocks rather than replaying a different body under a prior claim. A deliberately new endpoint ID is a new delivery scope, never generated automatically to evade an unknown attempt. There is no reset/retry-all control.
- HTTP response bodies are bounded/discarded; even a JSON response with reply/quick-operation fields cannot start a native mutation. Nonempty token produces exact HMAC-SHA1 over the sent bytes in `X-Signature: sha1=...`, plus `X-Self-ID`. Empty optional token means no signature; inspection says `signatureConfigured:false`.

Standalone `startNetworkGroup` without `store` offers only runtime-scoped duplicate suppression; **only gateway integration with the Store ledger provides restart no-replay**. Such standalone embedding must not be advertised as durable reporting. A failure before a ledger claim (admission busy, invalid/oversized serialization or claim-write failure) makes no network attempt and may be tried again by the existing outbox pump; once claimed, no automatic POST reattempt is possible.

## Verification

New isolated suites: `test/settings.test.js`, `test/network-group.test.js`, `test/network-gateway.test.js`. They cover schema/default/mapping purity, URL/path/security/bounds, global names/IDs/collisions, disabled/empty topology, canonical gateway durable pending preservation and later WS delivery, roles/format, HMAC, no quick operations/redirects/retries, response/timeout/concurrency bounds, real SIGKILL before POST effects, accepted/failed/unknown recovery across Store reopen, endpoint/payload identity, partial startup release, abort and safe diagnostics.

Validation commands run locally:

- `node --test test/settings.test.js test/network*.test.js`:20/20 isolated settings/network tests passed; the final full runs also include these tests plus stricter raw-path/null-URL cases.
- `npm test`:113/113 passed, including all86 original regressions,20 new settings/network tests and7 concurrent manager integration tests; no failures, skips or cancellations.
- `npm run check`: syntax and whitespace passed.
- `BUILDKIT_PROGRESS=plain npm run test:container`: local Unix-socket Docker runtime/test builds passed; nonroot read-only/network-none suite passed113/113, then synthetic CLI smoke passed HTTP send, native SSE → OneBot WS and graceful shutdown. This was rerun after all source/test changes (background verification `bg_c65f6bb2288a4e11a1b98992a8da8897`, exit0).

The baseline suite is preserved; original source tests were not edited. No frontend, manager, native API, actions, root package or Docker implementation was changed by this worker. Native login controls, secret persistence/redaction, admin security/revisions and auto-start application are manager integration work, not claimed delivered by the network module. No real WeChat delivery, remote TLS certificate, browser UI or phone scan was validated by these isolated tests.
