# Independent management dashboard contract

Status: implementation contract v1; native QR mapping checked against the login research report. This is a new independent API, not an implementation port. Read `docs/research/*.md` for observed reference behavior and adaptation limits. SnowLuma code/assets/native components must not be copied. Existing headless gateway APIs, durable identity/cursor/outbox/idempotency guarantees and 86 regression tests must remain compatible.

## Ownership and delivery

- K3 owns only `webui/**` and frontend implementation report, including later frontend corrections.
- Management worker owns new `src/manager*.js`, `test/manager*.js`, management fixture scripts, and its implementation report. Do not edit transport/gateway modules or frontend.
- Transport/config worker owns existing `src/config.js`, `src/transports.js`, `src/gateway.js` plus new network orchestration helpers and its isolated tests. Coordinate any store/action/native changes before touching them.
- Coordinator owns this contract, root CLI/build/container/documentation integration and browser QA.
- Builds/tests local only. No real WeChat sends or live-account destructive operations. Phone approval is a real-login verification gate, not simulated success.

## Management server and trust boundary

Export `startManager({dataRoot,host,port,bootstrapToken,webRoot,env=process.env,log,signal})` from `src/manager.js`, returning `{address(),close()}` (additional inspection methods optional). Missing host/port uses persisted system setting or safe default; explicit options/env are deployment locks. AbortSignal aborts startup and acquired resources; close is idempotent. Coordinator supplies `scripts/manager.js` as CLI.

A separate management listener (default `127.0.0.1:5088`) starts even before a native daemon/account is configured. Never expose management writes on the OneBot token/listener. Production serves `webui/dist` and `/api/*` same origin. Existing headless `npm start` continues to work; management gets a separate entry command.

Use independent administrator password authentication: first-run bootstrap requires an out-of-band private bootstrap token (mounted secret or generated private file; never public API/log output) plus a new password of at least 12 characters. Subsequent login takes password. Store only salted password hash; revoke sessions on password change. Opaque session cookie HttpOnly, SameSite=Strict, Path=/, Secure under HTTPS; bounded idle/absolute lifetime and failed-login throttle. CSRF token is session-bound and required as `X-CSRF-Token` for authenticated writes. Reject cross-origin/opaque Origin and unexpected Host; do not infer trusted proxy from arbitrary forwarded headers. Browser never receives native, OneBot or bootstrap secrets in a read API; no auth/localStorage tokens.

All API errors use `{error:{code,message,fields?}}`, with safe fixed messages, HTTP 400 validation, 401 unauthenticated, 403 origin/CSRF, 409 revision/conflict, 429 throttle, 502 native failure, 503 unavailable. Never expose raw native exceptions, request headers, URLs containing secrets, stack traces or chat content. Return `Cache-Control:no-store`, no CORS grant, nosniff, restrictive CSP for the local bundle. Bound request bytes, concurrent requests, sessions and retained logs. Static paths must not escape the bundle.

## Configuration persistence and apply

Use versioned complete desired settings, atomically written with private file/directory permissions and single manager ownership. Validate the whole candidate before writing. GETs redact all secrets to `""`; supplied empty secret preserves the existing value; `null` explicitly clears optional secrets only. Required active listener tokens are at least 16 printable nonspace ASCII characters. `secretState` reports configured/source/fallback, not secret length or value. Preserve env-secret file semantics; env-locked fields cannot be silently overridden in UI. No arbitrary file read/write endpoint.

PUT validates revision (optimistic concurrency), persists a new revision, then optionally performs controlled gateway stop/start. Report `{saved,applied,restartRequired,revision,effectiveRevision,errors:[]}` honestly. Applying a new topology may fail; saved success does not imply listener ready. Never delete or rebind an old account database automatically. A native/account/database binding mismatch remains a visible blocked state. Settings applying must serialize with login lifecycle and gateway close/start. Manager bind changes are saved for next process start; actual bound address is separately reported.

### Canonical settings (version 1)

```
{
  version: 1,
  native: {
    url: 'http://127.0.0.1:6174/', token: '', accountId: '',
    requestTimeoutMs: 10000, sendTimeoutMs: 30000,
    login: { timeoutSeconds: 180, computerName: 'WeChat Gateway',
             qrRefreshMode: 'auto', maxRefreshes: 3 }
  },
  gateway: {
    autoStart: true, databasePath: './data/gateway.sqlite',
    maxPending: 10000, initialCursor: null, statusIntervalMs: 15000
  },
  onebot: {
    heartbeatMs: 15000,
    networks: {
      httpServers: [], httpClients: [], wsServers: [], wsClients: []
    }
  },
  system: {
    host: '127.0.0.1', port: 5088,
    logLevel: 'info', logMaxEntries: 1000
  }
}
```

Fresh UI setup suggests one explicit HTTP listener on5700 with embedded WS and a new user-provided token, rather than silently opening several ports. Empty topology is valid and deliberate. Database path is constrained to the manager-owned data root; display the actual resolved path only after authentication. Initial cursor is a bootstrap-only decimal string and requires explicit warning when nonzero; never reset an existing cursor. Native HTTP URL only literal loopback, remote HTTPS required, no credentials/query/hash/dot traversal, redirects forbidden, never disable TLS verification.

Every network entry: `{id,name,enabled,accessToken,messageFormat}`; stable safe id, unique id and name across all arrays, `messageFormat:'array'|'string'`. `enabled` keeps disabled entries persisted; disabled client URL can be empty. Required active tokens may not be accidentally cleared. `reportSelfMessage` is not a supported editable setting until real outbound native projection semantics and tests are implemented; capabilities explain this.

- `httpServers[]`: `{...base,host,port,path,enableWebSocket,maxPayloadBytes}`. HTTP actions under normalized path; optional embedded WS with universal/api/event paths. Downstream SSE is not included in this delivery; show unavailable, do not confuse native SSE with downstream events.
- `wsServers[]`: `{...base,host,port,path,role,maxPayloadBytes}`; role `Universal|Api|Event`.
- `wsClients[]`: `{...base,url,role,reconnectIntervalMs,maxPayloadBytes}`; ws only loopback else wss, no URL credentials/query/hash, no redirect, no automatic action replay.
- `httpClients[]`: `{...base,url,timeoutMs}`; signed OneBot event POST (HMAC-SHA1 with secret in `X-Signature: sha1=...`, `X-Self-ID`), no redirects, remote HTTPS, bounded response, **no quick operations, no automatic retries**. POST success means receiver acceptance, not WeChat delivery.

Bounds: bind host allowlist127.0.0.1/::1/0.0.0.0; production port1..65535 (tests may use0); no active bind conflicts including wildcard overlap; path normalized pathname, no query/hash or traversal. Heartbeat1000..120000ms; reconnect1000..30000ms; native request/send1..120000ms; maxPending1..100000; maxPayloadBytes1024..262144 (preserve safe maximum); POST timeout100..120000ms. Hard transport concurrency/buffer limits remain fixed read-only diagnostics. Per-endpoint formatting changes only `message` to escaped CQ string on message events; preserve original durable event and raw_message.

Multi-transport publication preserves existing documented minimum guarantee: outbox clears after at least one enabled event transport confirms a socket write or successful POST. This is not per-client replay, application ACK or recipient delivery. Disabled/no consumer cannot discard pending events. HTTP POST must not block indefinitely or create unbounded concurrent posts. Starting a desired network group should clean up all newly acquired resources on partial failure and preserve explicit error state.

No automatic POST retries also applies to repeated outbox drain and process restart: persist an attempt claim in the same gateway SQLite before POST, keyed stable endpoint id + durable outbox event id with payload hash only (no body/token/URL). Accepted results may satisfy a later drain without re-POST; failed/unknown claims block repeat POST for that endpoint/event, while WS/other endpoints may still deliver. Preserve these records; no reset/retry-all UI. A new configured endpoint id constitutes a new delivery scope and must not be created automatically to bypass an unknown attempt. Network worker is authorized to add the minimal Store ledger seam and expose `publish(event,{eventId})`; legacy WS ignores the second argument.

## Routes (front/backend stable shape)

Successful JSON routes below return the listed shape directly (no `{data:...}` wrapper).

| Method/path | Input | Response |
|---|---|---|
| GET `/api/session` | none | `{initialized,authenticated,csrfToken?:string}` |
| POST `/api/session/bootstrap` | `{bootstrapToken,password}` | `{initialized:true,authenticated:true,csrfToken}` + cookie |
| POST `/api/session/login` | `{password}` | `{initialized:true,authenticated:true,csrfToken}` + cookie |
| POST `/api/session/logout` | `{}` | `{authenticated:false}` + revoke cookie |
| POST `/api/session/password` | `{currentPassword,newPassword}` | `{authenticated:false}` + revoke all sessions |
| GET `/api/config` | none | `{revision,effectiveRevision,restartRequired,config,secretState,lockedFields,applyErrors}` |
| PUT `/api/config` | `{revision,config,apply:boolean}` | `{saved,applied,restartRequired,revision,effectiveRevision,errors:[]}` |
| POST `/api/config/apply` | `{}` | same apply result, do not persist new revision |
| GET `/api/status` | none | status shape below |
| GET `/api/accounts` | none | `{items:[safeNativeAccount],selectedAccountId}` |
| POST `/api/accounts` | `{alias}` | safe native account; does not silently replace selected binding |
| POST `/api/native/test` | optional `{url,token}` candidate | `{reachable,apiVersion,serverId,code?}`; no mutation/persist |
| POST `/api/gateway/start` | `{}` | `{state,code?}` |
| POST `/api/gateway/stop` | `{}` | `{state:'stopped'}`; no logout/deletion |
| GET `/api/logs?after=0&limit=200` | bounded exact decimal sequence | `{items:[{id,time,level,code}],nextCursor,truncated}` |
| GET `/api/capabilities` | none | `{supported:[],unsupported:[{id,reason}],limits:{...},deliverySemantics:string}` |
| GET `/api/preferences` | none | `{revision,preferences}` |
| PUT `/api/preferences` | `{revision,preferences}` | `{saved:true,revision,preferences}` |

Status shape:
```
{
 time, setup: {phase, nextAction},
 native: {configured,reachable,apiVersion?,serverId?,account:null|{id,alias,ownUsername,authenticated,connection},code?},
 gateway: {state:'unconfigured'|'stopped'|'starting'|'running'|'blocked'|'error',code?,
           inspection:null|{startedAt,closed,halted,status,storage,transport}},
 system: {version,nodeVersion,platform,uptimeSeconds,memory:{rss,heapUsed},
          listening:{host,port},restartRequired},
 config: {revision,effectiveRevision}
}
```
Existing `gateway.inspect()` currently returns `{startedAt,closed,halted,status,storage,transport}`. `Store.stats()` exposes cursor/pendingEvents/mappedUsers/mappedGroups/mappedMessages/sendIntents/sendStates (counts only). Transport extension should expose aggregate and per-network facts with stable ids, no credentials. Count mappedMessages is **mapping count**, not a fabricated full chat history count. `setup.phase` derives from real prerequisites: `administrator` → `native` → `account` → `wechat-login` → `onebot` → `ready`; being logged into the dashboard is not WeChat authenticated.

## QR/login routes

Source: `docs/research/login-and-management.md` sections1–2. Native scope is `login` (or account-authorized admin/owner), account creation requires wildcard admin/owner. Read/send-only native tokens cannot log in: present a permission remedy, not repeated password prompts. UI default login180s; manager range30..900s; maxRefreshes0..3; computerName1..100 UTF-8 bytes. Server forwards canonical body `{strategy,qrRefresh:{mode,maxRefreshes},allowQr:strategy!=='saved-device',forceQr:false,timeoutSeconds,computerName}` to `POST /v1/accounts/{a}/login-attempts` with a stable native Idempotency-Key. Use native `/login-attempts/{id}` GET/DELETE and `/qr?generation=N`. No native immediate refresh endpoint exists.

| Method/path | Input | Response |
|---|---|---|
| POST `/api/login/start` | `{requestId,strategy,timeoutSeconds?,computerName?,qrRefreshMode?,maxRefreshes?}` | login snapshot below; requestId is client UUID-like idempotency intent |
| GET `/api/login` | none | login snapshot, read-only, never silently starts or retries a mutation |
| GET `/api/login/qr?attemptId=ID&generation=N` | exact observed attemptId and positive safe-integer generation | bounded `image/png`, no-store, authenticated cookie; no bearer in URL |
| POST `/api/login/refresh` | `{requestId,attemptId,generation}` | login snapshot; explicit cancel-then-new-QR flow, NOT a native refresh endpoint |
| POST `/api/login/cancel` | `{attemptId}` | login snapshot after cancel and account recheck |
| POST `/api/account/disconnect` | `{}` | `{state:'disconnected',trustRetained:true}`; stop gateway first |
| POST `/api/account/logout-local` | `{confirm:true}` | `{state:'logged_out',serverRevocation:'not_requested'}`; stop gateway first, explicit UI confirmation |

```
{
 serverTime: 'RFC3339',
 intent: null | {requestId,accountId,unknownAcceptance:boolean},
 attempt: null | {
   id,accountId,state,updatedAt,
   qrGeneration:null|number,expiresAt:null|number,qrAvailable:boolean,
   lanChallenge:null|string,reason:null|string,code:null|string,method:null|string,
   authenticationMayBeActive:boolean,authenticationAcceptedButNotInstalled:boolean
 },
 account: null | {id,alias,ownUsername,authenticated,connection},
 confirmedOnline:boolean, canRefresh:boolean, canCancel:boolean
}
```

Whitelist result metadata only; do not forward unknown result/profile/storage fields. Real emitted states: `starting`, `resuming`, `awaiting_scan`, `awaiting_approval`, `authenticating`, `succeeded`, `needs_login`, `expired`, `rejected`, `cancelled`, `failed`. Unknown state stays visible unsupported; never guess success. QR is permitted only in awaiting_scan/awaiting_approval AND qrAvailable; approval may have no PNG. expiresAt is Unix seconds, not milliseconds; countdown uses serverTime to compensate client skew. Automatic native QR generation changes can reach1..4 with3 refreshes, and never replace a scanned challenge. `lanChallenge:'waiting_for_phone'` needs phone-to-host LAN reachability guidance.

On image generation409/404, re-read operation and hide stale image, not new-login POST. Fetch native PNG, verify signature/MIME/bounded bytes and re-read operation to drop raced generation/state; UI fences image by accountId+attemptId+generation, removes old image immediately on update. `succeeded` requires fresh authenticated+online account status before confirmedOnline or gateway startup. Show unverified capability warning: native upstream documents profile/phone/LAN validation limits, so creating an empty account does not guarantee real device compatibility.

Native has no list-all-attempts or lookup-by-login-key GET. Persist intent before POST and retain operation id across reload/restart. Unknown POST acceptance remains `unknownAcceptance:true`; do not automatically create another operation or new key. Explicit operator retry may replay the original normalized request/key via `/api/login/start` with the same requestId (idempotent native lookup semantics); UI labels this continuing the original attempt, not new login. Config/backend/account identity changes must not replay old intent against new authority. Account creation similarly uses a manager-generated stable explicit native account ID, and after a lost POST response performs read-only GET of that same ID instead of blind duplicate creation.

Manual refresh only while awaiting_scan or terminal; never during awaiting_approval/authenticating. Cancel old active attempt and observe its terminal result; if cancellation acceptance/cleanup uncertain expose busy and retain the replacement intent, do not start another key. Re-read account first: authenticationMayBeActive/acceptedButNotInstalled is not revocation. Cancel during approval needs clear user confirmation and account recheck. Disconnect retains trust; local logout is not remote revocation and never deletes history. No remote logout/forget/delete endpoint is in this delivery.

Reconnect uses an explicit saved-device login start (allowQr:false), not unkeyed /connect; needs_login offers deliberate QR start. Backend unavailable/auth forbidden/account busy/expired/cancelled/interrupted are actionable errors. Native daemon restart may mark recorded operation failed/operation_interrupted; retire its QR and require intentional new attempt. Native profile identity/database mismatch remains blocked, never fresh-database auto-reset.

## Preferences (independent of runtime policy)

Persist a separate private preferences record with own revision. Reject unknown unsafe fields. No arbitrary CSS, external wallpaper fetch, custom JS or code-update executor.

```
{
 appearance: {
   mode:'system', accent:'#38bdf8', sidebarStyle:'panel', density:'cozy',
   radius:12, scale:1, fontSans:'system', fontMono:'system',
   reduceMotion:false, disableMotion:false, highContrast:false,
   background:{type:'none',color:'#0b1220',gradient:'aurora'},
   timeFormat:'24h', pollInterval:3000
 },
 layout: {
   overviewWidgets:[{id:'status',visible:true},{id:'connections',visible:true},
                    {id:'storage',visible:true},{id:'system',visible:true},
                    {id:'activity',visible:true},{id:'setup',visible:true}],
   navItems:[{id:'overview',visible:true},{id:'account',visible:true},
             {id:'onebot',visible:true},{id:'logs',visible:true},
             {id:'settings',visible:true}],
   defaultRoute:'overview'
 },
 logs:{levels:['info','warn','error'],maxLines:1000,autoScroll:true,wrap:true}
}
```

Preferences mode light/dark/system; sidebar panel/follow/accent; density cozy/compact; radius0..24 px; scale0.9..1.2; sans system/inter/serif and mono system/mono (no remote font request); background none/solid/gradient, finite allowlisted original gradients; time12h/24h; poll0..60000 (0 pauses **dashboard reads only**, not heartbeat/intake). Always respect OS reduced-motion too. Keep essential settings/logout navigation reachable even when custom nav hides other entries. Widget order can be changed by accessible move buttons and optionally drag; mobile single column never overflows viewport.

## Verification gates

1. Original headless 86 regressions; new settings validation/network semantics/formatting tests; atomic failed startup cleanup.
2. Manager auth/bootstrap/rate-limit/cookie/CSRF/origin/redaction/path traversal/revision/private persistence tests.
3. Synthetic native login fixture: unconfigured, forbidden, create/select, QR generation change, waiting/scanned only if upstream supports it, expired, cancel, successful authenticated+online, offline reconnect and restart persistence; assert no auto mutation retry.
4. Frontend production build and same-origin backend; browser at desktop and phone width, light/dark and reduced-motion, first-run through connected fixture; edit-save-reload config and appearance, saved-vs-applied failure, QR refresh/cancel/error, all routes and config groups.
5. Local nonroot read-only/network-isolated container regression plus production bundle served; no secrets/chat text in logs/API unauthenticated or readback.
6. Real phone scan requires user approval. Document separately if unavailable; never report synthetic completion as live WeChat login or live message round-trip.
