# First-run management and WeChat login contract

## Status and scope

This is a source-backed design report, **not a statement that a management UI is implemented**. It inventories the native HTTP/CLI contract and the current OneBot source, then specifies a proposed manager. Only this report was changed; no daemon was started, account created, login attempted, credential read, browser used, or message sent.

Native source snapshot: `agent-wechat` commit `bf0400a3b3cde46727e38952752642f718d7ea63` (clean when inspected). `agent-wechat-onebot` is a folder workspace without its own Git metadata, so the references below describe the inspected files rather than a fabricated commit. Line numbers are snapshot evidence and should be rechecked after source changes.

**Main findings**

1. The native daemon can serve an empty account registry. Account creation and login are separate operations; `202` login acceptance is not authentication.
2. Login exposes an asynchronous operation and a **PNG of the issued challenge**, addressed by operation ID and `qrGeneration`. There is no native HTTP “refresh QR now” route. Automatic refresh happens inside the same operation only before scanning; manual refresh means a new attempt.
3. OneBot currently validates config and the native account before binding transports. A new, unprovisioned account cannot reach a management page through that entry point. A manager must run independently of gateway readiness and supervise, not weaken, existing identity binding.
4. Native owner credentials, scoped native management credentials, gateway native credentials, OneBot client tokens and browser admin sessions are different authorities. Never use one as another.
5. Native capability flags do not establish fresh-account/phone compatibility. `FEATURES.md` identifies stopped supported official-profile takeover as the validated initial scope and calls out LAN challenge/live validation gaps [F1].

## Evidence map

Paths prefixed `N/` are relative to `../agent-wechat/packages/native-client-rust/` from this repository root. Paths prefixed `G/` are relative to this repository. These are real source paths, not proposed implementation locations.

| Ref | Source and lines | Evidence |
| --- | --- | --- |
| N1 | `N/crates/wechat-api/src/lib.rs:34–109, 407–463` | Product/version, owner vs scoped grants, Bearer auth, canonical alias resolution |
| N2 | `N/crates/wechat-api/src/lib.rs:485–625` | Owner-bound shutdown, daemon status, list/create/get account, login acceptance |
| N3 | `N/crates/wechat-api/src/lib.rs:627–714` | Operation scopes, cancellation, generation-checked PNG, disconnect/local logout |
| N4 | `N/crates/wechat-api/src/actions.rs:2–23, 104–126, 152–194` | Preferred lifecycle routes, account alias/autoConnect, connect/logout/forget |
| N5 | `N/crates/wechat-core/src/runtime.rs:123–193, 619–816` | Login request/defaults, account state, cancel, QR retrieval, admission/idempotency |
| N6 | `N/crates/wechat-core/src/runtime.rs:818–957` | Progress cancellation guard, active/session renewal, saved-device fallback |
| N7 | `N/crates/wechat-core/src/runtime.rs:1007–1137` | QR generation, scanning, approval, deadline, retry, refresh and terminal states |
| N8 | `N/crates/wechat-core/src/runtime.rs:1914–1985, 2096–2161` | Worker reconnect policy, sanitized login failures, white PNG rendering |
| N9 | `N/crates/wechat-core/src/actions.rs:126–135`; `N/crates/wechat-core/src/logout.rs:4–175` | Saved-only connect and one-attempt logout/forget/restart behavior |
| N10 | `N/crates/wechat-api/src/lib.rs:995–1007, 1101–1229` | Idempotency header parser, token lifecycle, exact router paths/body limit |
| N11 | `N/crates/wechat-store/src/operations.rs:31–41, 70–151, 163–182, 406–440` | Operation storage, grants, managed-account creation, operation events/recovery |
| N12 | `N/crates/wechat-store/src/lib.rs:134–141, 265–274, 355–384` | Account wire record, local account ID and alias restrictions |
| N13 | `N/crates/wechat-api/src/contracts.rs:302–313, 339–359` | Exported operation/status wire types |
| N14 | `N/crates/wx/src/login.rs:17–28, 105–215, 216–324`; `N/crates/wx/src/main.rs:466–505, 1339–1352` | CLI flags, PNG presentation, receipts, polling and Ctrl-C |
| N15 | `N/crates/wechat-api/src/lib.rs:111–117, 189–205, 318–404, 2254–2296` | Error envelope/mapping and saved-only idempotency fixture |
| N16 | `N/crates/wechat-core/src/upstream.rs:343–372`; `N/crates/wechat-protocol/src/client.rs:736–746` | Challenge PNG/expiry forwarding and local expiry against Unix time |
| F1 | `N/FEATURES.md:3–14, 24–33` | Implementation vs live evidence, supported-profile scope, phone/LAN limitations |
| G1 | `G/src/config.js:10–46`; `G/src/index.js:4–35` | Required config/secrets, startup, stop, redacted errors |
| G2 | `G/src/gateway.js:7–36, 83–155` | Pre-listen native verification, store binding, readiness/retry/halt and close |
| G3 | `G/src/native.js:8–52, 79–177` | Sanitized errors, URL/TLS validation, private token, bounded JSON HTTP |
| G4 | `G/src/store.js:107–125, 186–204, 261–270` | Private directory, gateway tables, immutable backend/account binding |
| G5 | `G/src/transports.js:24–57, 132–150, 182–195` | OneBot auth/query-token compatibility, Origin rule, action handling/headers |
| G6 | `G/test/fake-native.js:4–24, 47–68, 95–143`; `G/package.json:8–15` | Existing synthetic HTTP/SSE harness and check commands |

## 1. Observed native API: exact route/body/result matrix

All paths here are **native daemon routes**, not manager routes. `{a}` is a canonical local registry account ID, not `ownUsername` or a numeric OneBot ID. Aliases are resolved before account-scoped permission checks [N1]. Use canonical IDs in persisted gateway configuration: the current gateway requires response `account.id === configured accountId` [G3].

All except `GET /health` require `Authorization: Bearer <native credential>`. Missing/invalid/expired/revoked credentials produce `401 unauthorized`; insufficient scope or account grant produces `403 forbidden`. Owner credentials bypass scope checks; scoped `admin` satisfies individual scopes **but does not bypass the accounts allowlist** [N1]. Unless shown otherwise, JSON mutations use `Content-Type: application/json`; lifecycle actions with no body need no invented `{}`. Bodies with `deny_unknown_fields` reject unknown fields. Framework JSON/query extraction errors need not use the native error envelope.

| Method and path | Required authority | Request | Success and meaning | Evidence |
| --- | --- | --- | --- | --- |
| `GET /health` | None | None | `200 {"status":"ok"}`; process HTTP liveness only | N10 |
| `GET /v1/status` | `read` (no account filter) | None | `200 {serverId,dataDir,pid,ownershipGeneration,version,state:"ready"}`; not account-login readiness | N2, N13 |
| `GET /v1/accounts` | `read` | None | `200 {items:[accountStatus...]}`, filtered to allowed readable accounts | N2 |
| `POST /v1/accounts` | Owner or scoped `admin` with `accounts:["*"]` | `{ "id"?:string, "alias"?:string }` | `201` account record `{id,storageMode,profilePath,schemaCompatibility}`; not a status object and not logged in | N2, N11, N12 |
| `GET /v1/accounts/{a}` | `read` for `a` | None | `200` account status (below) | N2, N5 |
| `PATCH /v1/accounts/{a}` | `admin` for `a` | `{ "alias"?:string, "autoConnect"?:boolean }` | `200` account status; stores policy, does not itself log in | N4 |
| `POST /v1/accounts/{a}/login-attempts` | `login` for `a` | `LoginRequest`; optional native `Idempotency-Key` | `202 NativeOperation`, initially `kind:"login", state:"starting", result:{}` | N2, N4, N5 |
| `GET /v1/accounts/{a}/login-attempts/{id}` | `login` for login operation | None | `200 NativeOperation`; operation must belong to account | N3, N4 |
| `GET /v1/accounts/{a}/login-attempts/{id}/qr?generation=1` | `login` for `a` | Optional native `generation:u64` query | `200 image/png`, `Cache-Control: no-store`; generation mismatch `409 login_challenge_superseded`, unavailable challenge `404 login_challenge_unavailable` | N3, N5 |
| `DELETE /v1/accounts/{a}/login-attempts/{id}` | Scope for operation kind; login uses `login` | None | `200 NativeOperation`, normally `cancelled` for active login; terminal operation remains terminal | N3, N4, N5 |
| `POST /v1/accounts/{a}/login-attempts/{id}/cancel` | Same as DELETE | None | Same cancellation implementation | N4 |
| `POST /v1/accounts/{a}/connect` | `login` for `a` | None | `202` login operation with defaults but `allowQr:false`; may become `needs_login`, cannot present QR | N4, N9 |
| `POST /v1/accounts/{a}/disconnect` | `login` for `a` | None | `200 {state:"disconnected",trustRetained:true}`; stops desired connection, retains trust | N3, N5 |
| `POST /v1/accounts/{a}/logout` | `login` for `a` | **Required** `Idempotency-Key`, no JSON body | `202` logout operation; local inhibition committed before optional remote request | N4, N9 |
| `POST /v1/accounts/{a}/forget-credentials` | `login` for `a` | Required `Idempotency-Key`, `{ "confirm":true }` | `202 kind:"forget_credentials"`; forgets local authorization, no remote logout, history retained | N4, N9 |
| `POST /v1/accounts/{a}/auth/logout-local` | `login` for `a` | None | `200 {state:"logged_out",serverRevocation:"not_requested"}`; local-only, not server revocation | N3 |
| `GET /v1/accounts/{a}/operations/{id}` | Kind-specific; see below | None | `200 NativeOperation`, needed for logout/forget as well as login | N3 |
| `POST /v1/tokens` or `/v1/access-tokens` | **Owner only** | `{name,accounts:string[],scopes:string[],expiresAt?:integer}` | `200 {token,grant}`; raw newly issued token returned, grant includes digest | N10, N11 |
| `GET /v1/tokens` or `/v1/access-tokens` | **Owner only** | None | `200 {items:[grant...]}`; do not forward digests to UI | N10, N11 |
| `DELETE /v1/tokens/{id}` or `/v1/access-tokens/{id}` | **Owner only** | None | `200 {revoked:boolean}` | N10 |
| `POST /v1/daemon/shutdown` | **Owner only**, not scoped admin | `{pid,serverId,ownershipGeneration}` matching current process/store | `200 {state:"stopping",logout:false}`; stale identity `409 daemon_ownership_mismatch` | N2 |

Native aliases retained in the router [N10]: `POST /v1/accounts/{a}/auth/login` is the same login handler; `POST /v1/accounts/{a}/auth/disconnect` is the same disconnect; `GET/DELETE /v1/accounts/{a}/operations/{id}` are generic inspection/cancel; `GET /v1/accounts/{a}/operations/{id}/qr` is the same QR handler. Prefer `/login-attempts` for manager login plumbing. There is **no list-all-attempts endpoint and no POST QR refresh endpoint** in these route definitions. Retain operation IDs yourself.

Generic operation permissions are not simply `read`: login/logout/forget require `login`, media-writeback requires `media`, message recall requires `send`, sync/metadata require `read`, and other kinds require `admin`. The handler first checks one admitted account scope and then the operation's exact kind [N3]. A read-only token cannot inspect a login operation.

### 1.1 Account creation, identity and readiness

Native `id`/`alias` are 1–64 ASCII alphanumeric, `_` or `-`; alias collisions return `account_alias_conflict` [N12, N15]. If API `id` is omitted it generates `account-<random u64>`; the API accepts `{}` but the CLI creation command requires an ID or `--alias` [N2, N14]. Use an explicit manager-generated stable ID before the POST: creation has no native idempotency key, so after a lost response **GET that ID and verify it rather than blindly create another**. Do not assume all duplicate-account storage errors have a special public code.

Creation registers a managed profile directory, initially `schemaCompatibility:"unverified"` [N11, N12]. This does not prove that a fresh managed account can complete a real phone login on a particular deployment. Provide an advanced “existing native account” path and clearly describe supported official-profile setup outside the ordinary first-run flow; do not silently attach arbitrary filesystem paths or claim stopped-app ownership. Native `POST /v1/profiles/official` exists and is wildcard-admin restricted [N2], but its specialized file-selection contract is not needed for the proposed basic manager and must not be exposed as an unrestricted file API.

`accountStatus` is assembled at `runtime.rs:619–645` [N5], with:

- `id`, `alias`, `ownUsername`, `storageMode`, `schemaCompatibility`, `nativeRuntime`, `autoConnect`;
- `authenticated`, `connection` (`online`, `reconnecting`, `disconnected`), `incomingTransport` (`native_push`, `simulator_push`, `heartbeat_polling`, `disconnected`), `contactSyncReady`;
- `pendingProjectionBatches`, `pendingCursorProjection`, `pendingReadProjections`, `pendingRecallProjections`, `pendingMessageRecalls`, `pendingSavedLoginProjection`, `profileRecoveryPending`.

`authenticated` means saved state **and** validation for the current daemon ownership generation. A saved credential file alone is insufficient. `connection:"online"` requires authenticated state plus desired connection; incoming push/catalog readiness are independent. A daemon can say `state:"ready"` with zero logged-in accounts. Production probing must validate `version.product === "agent-wechat"`, `version.backend === "native"`, `apiVersion === 1`, `serverId`, required capabilities and selected account; simulator status is intentionally distinguishable [N1, N2]. Do not reject future extra identity fields, but reject unsupported API/backend identity.

### 1.2 LoginRequest and operation wire format

```json
{
  "strategy": "auto",
  "qrRefresh": { "mode": "auto", "maxRefreshes": 3 },
  "allowQr": true,
  "forceQr": false,
  "timeoutSeconds": 300,
  "computerName": "agent-wechat"
}
```

These are native defaults [N5]. `strategy` is exactly `auto | saved-device | qr` (kebab-case); refresh mode is `auto | manual`. Native validation requires timeout **10–900 seconds**, a nonempty computer name of at most 100 UTF-8 bytes, `maxRefreshes <= 3`, and disallows QR strategy with `allowQr:false`. `forceQr:true` normalizes strategy to `qr` before hashing the request. Prefer sending a fully normalized body and omit deprecated-style `forceQr` from the UI. The CLI is stricter on timeout (**30–900 seconds**) [N14]. A manager may deliberately use the CLI-compatible 30–900 range but must not misdescribe it as the native minimum.

Native login idempotency is optional; require it at the manager boundary. Native HTTP keys are 1–200 printable ASCII bytes (spaces permitted), and same account/key + normalized request returns the original operation; changed request returns `409 idempotency_conflict` [N5, N10, N15]. Use UUID-like keys without spaces. Persist intent before POST, including account, normalized request, key, backend identity and, once known, returned operation ID. A timeout reading POST is **unknown acceptance**, not proof of no operation: replay exactly the original key/body. A deliberate new attempt needs a new key. Account gates reject concurrent login/logout with `409 operation_in_progress`; cancellation does not instantly release a network worker [N5].

```json
{
  "id": "opaque-operation-id",
  "accountId": "local-account-id",
  "kind": "login",
  "state": "awaiting_scan",
  "result": {
    "qrGeneration": 1,
    "expiresAt": 1800000000,
    "qrAvailable": true,
    "lanChallenge": null
  },
  "createdAt": "RFC3339 timestamp",
  "updatedAt": "RFC3339 timestamp"
}
```

IDs are opaque strings; `state` and `result` are strings/arbitrary JSON in the exported types, **not a generated closed enum** [N13]. The example is synthetic. `expiresAt` is the challenge's native `u32` Unix-seconds timestamp, distinct from the overall monotonic attempt deadline [N7, N16]. The manager should return its own server time to render countdowns without trusting browser clock skew. Results replace, rather than merge, across operation updates [N6]; successful `result` need not retain QR fields.

## 2. QR interaction and login state machine

### 2.1 Observed operation states and result matrix

| Native state | Source conditions / useful result | UI behavior |
| --- | --- | --- |
| `starting` | Accepted/persisted before worker starts; `{}` | Show “Starting”; disable duplicate start; polling allowed |
| `resuming` | `method:"active"`, `"saved_device"` or `"official_saved_device"` | “Checking saved session”; no QR assumption |
| `awaiting_scan` | `qrGeneration`, `expiresAt`, `qrAvailable:true`, `lanChallenge` | Fetch exact-generation PNG; show scan instructions/countdown |
| `awaiting_approval` | Phone scanned **or** challenge has no PNG (saved-device approval); QR availability may still be true | Show “Confirm on your phone”; do not reset/reissue automatically |
| `awaiting_scan` / `awaiting_approval` with retry detail | `connection:"retrying"`, `reason:"temporary_transport_failure"`, `pollFailures` | Keep same generation and issued PNG; show reconnecting, not a new attempt |
| `authenticating` | Phone approved; completion/install/profile admission in progress; `{}` | Hide QR and show “Finishing login”; no ready claim yet |
| `succeeded` | `method:"active_or_renewed"` or `"approved_login"`, `profile` | Fetch fresh account/status and verify identity before starting gateway |
| `needs_login` | `reason:"no_usable_saved_trust"`; saved-only/no QR fallback | Offer explicit QR attempt with a new key |
| `expired` | Overall deadline gives `reason:"attempt_deadline"`; challenge expiry may give `{}` | Hide/invalidate QR, offer new attempt; do not infer which timer if reason absent |
| `rejected` | Upstream rejected or cancelled on phone; `{}` | Show phone refusal/cancellation; offer new attempt |
| `cancelled` | Local cancel/stopping; may include `authenticationMayBeActive` or `authenticationAcceptedButNotInstalled` | Stop polling after final read, hide QR, re-read account; not remote logout |
| `failed` | Sanitized failure `code`, often `retryable:false`; restart recovery gives `operation_interrupted` | Show classified remedy; no automatic fresh login |
| Unknown state | Native wire types allow future strings | Safe “unsupported operation state”; stop new mutations; allow controlled re-read |

Worker branch evidence: [N6, N7]; cancellation/restart result evidence: [N5, N11]. CLI terminal recognition additionally includes `approval_required` and `challenge_required`, but the inspected core worker does not emit those states [N14]; tolerate them as an unsupported/manual-action terminal outcome, not as proof they are currently produced.

```mermaid
stateDiagram-v2
    [*] --> starting: POST login-attempts + stable key
    starting --> resuming: auto or saved-device trust
    resuming --> succeeded: active heartbeat/renewal accepted + installed
    resuming --> needs_login: saved-only and no usable trust
    starting --> awaiting_scan: issue QR, generation 1
    resuming --> awaiting_scan: QR fallback allowed
    resuming --> awaiting_approval: saved-device challenge, possibly no PNG
    awaiting_scan --> awaiting_scan: Pending or retryable transport error, same generation
    awaiting_scan --> awaiting_scan: Expired + auto + budget, generation increases
    awaiting_scan --> awaiting_approval: Scanned
    awaiting_approval --> awaiting_approval: waiting or transport retry, no QR refresh
    awaiting_scan --> authenticating: Approved
    awaiting_approval --> authenticating: Approved
    authenticating --> succeeded: completion + fenced install + profile admission
    awaiting_scan --> expired: refresh disabled/exhausted or attempt deadline
    awaiting_approval --> expired: expiry/deadline, never replace scanned challenge
    awaiting_scan --> rejected: phone reject/cancel
    awaiting_approval --> rejected: phone reject/cancel
    starting --> cancelled: cancel/stop
    resuming --> cancelled: cancel/stop
    awaiting_scan --> cancelled: cancel/stop
    awaiting_approval --> cancelled: cancel/stop
    authenticating --> cancelled: cancellation race, auth outcome may be active
    starting --> failed: admission/worker failure
    resuming --> failed: non-auth transport/profile failure
    awaiting_scan --> failed: nonretryable poll/LAN error
    awaiting_approval --> failed: nonretryable poll/LAN error
    authenticating --> failed: completion/profile failure
    succeeded --> [*]
    needs_login --> [*]
    expired --> [*]
    rejected --> [*]
    cancelled --> [*]
    failed --> [*]
```

The diagram summarizes observed worker branches, not an assurance that every error transition is listed at every node. Cancellation/deadline checks are cooperative; the configured timeout is not a hard HTTP-response SLA for all blocking work. A manager timeout must not manufacture a native terminal state [N5–N7].

### 2.2 PNG generation, refresh, races and cancel contract

- **Use the issued PNG; do not create a QR from its bytes, a guessed login URL, operation ID, or a token.** The core decodes a PNG bounded to 1024×1024, adds an 8-pixel white border on all sides, re-encodes it, and stores it encrypted under the account/operation [N5, N8]. The CLI reads those pixels, not an alternative QR payload [N14]. `qrGeneration` is a challenge generation counter, **not QR symbol version or native API version**.
- Fetch only when state permits and `qrAvailable === true`: `GET .../{id}/qr?generation=<observed generation>`. Native generation query is optional, but the manager must require a positive safe integer. Native checks the operation generation, then returns `image/png; no-store` [N3]. QR is available only in `awaiting_scan`/`awaiting_approval`; other states return unavailable [N5]. No browser direct native-token URL and no token query string.
- The worker starts at generation 1. On `Expired`, refresh is permitted only when **not scanned**, PNG is nonempty, QR allowed, mode `auto`, and `generation <= maxRefreshes`. It increments generation and calls challenge refresh; the overall attempt timer does not reset [N7]. Default maximum 3 refreshes permits generations 1–4, not just 1–3. With max 0, no replacement. Refresh errors become failure; `manual` means terminate on expiry, not “wait for a hidden refresh endpoint.”
- `Scanned` latches for the attempt. Never replace a scanned/approval challenge automatically, including on transport failure. Saved-device login can have no PNG and immediately await phone approval. `lanChallenge:"waiting_for_phone"` needs a reachability message, not a promise that scan alone finishes login [N7, N14].
- UI generation changes immediately retire the previous image and cancel/discard its pending response. On `409 login_challenge_superseded`, re-read operation and request the new generation; on `404 login_challenge_unavailable`, re-read operation and remove stale display. Do not interpret either as “create a fresh attempt.” Validate PNG signature, MIME and bounded bytes in the server; do not forward arbitrary HTML/errors as images.
- Native generation check and PNG read are separate calls to storage, and the worker writes PNG before publishing the new operation generation [N3, N7]. Thus the handler is **not an atomic versioned-blob guarantee** under a refresh race. The manager should re-read the operation after fetching the PNG and drop results if generation/state changed, and the UI must fence by `{accountId,attemptId,generation}`. This narrows but does not prove elimination of the native race; a fully atomic guarantee would require native work outside this report's ownership. Test that race rather than claiming byte/version atomicity.
- Recommended manual “New QR” flow: explain it cancels/replaces the current attempt; accept only `awaiting_scan` or already terminal attempts, never silently during approval/authenticating. Cancel active attempt, observe cancellation, and start a **new** QR-strategy operation/key. Native may still report `operation_in_progress` until worker cleanup; keep the same pending replacement key/body and expose retryable busy, not duplicate attempts. If account became authenticated, stop and ask the operator to choose whether a new login is actually intended.
- `DELETE` is safe to repeat against the same operation; terminal states remain terminal [N5]. During `authenticating`, cancellation can report `authenticationMayBeActive`; after approved completion a cancellation check can report `authenticationAcceptedButNotInstalled`. Do not claim “phone session revoked,” nor auto-call logout/forget to compensate. Account re-read and operator choice are required.
- A browser reload resumes the recorded operation ID/key, not a new POST. A native daemon restart marks interrupted login operations `failed` with `{code:"operation_interrupted",stagedDataRetained:true}`; it does not resume the old QR network task [N11]. Clear the image and require a new intentional attempt.

### 2.3 Failure and lifecycle semantics

Synchronous native errors are generally `{ "error": { "code": "..." } }` [N15]. Distinguish HTTP transport failure/invalid JSON from a valid operation with `state:"failed"`.

| Error/status or result | Source / interpretation | Manager response |
| --- | --- | --- |
| `400 invalid_request` | Invalid login options via general error mapping | Field validation; no retry with modified body under same key |
| `400 idempotency_key_required` / `invalid_idempotency_key` | Header missing/malformed where required | Reject before native I/O |
| `403 owner_token_required` | Token issue/list/revoke or daemon shutdown with scoped grant | Explain owner-only action; never silently escalate |
| `404 account_not_found`, `not_found` | Missing account/operation storage lookup | Clear selection/offer recovery; do not create automatically |
| `409 operation_in_progress`, `idempotency_conflict` | Account mutation gate or key/body disagreement | Busy vs intent conflict are separate UI states |
| `409 account_identity_mismatch`, `account_device_mismatch`, `account_database_password_mismatch`, `profile_identity_unavailable` | Identity/profile admission failure | Stop login/gateway; preserve store; repair outside UI, no fresh database auto-reset |
| `409 profile_database_unavailable`, `profile_changed_during_login`, `profile_resource_limit`, `profile_keys_unavailable` | Profile admission | Keep exact safe code, do not infer bad password from every open error |
| `503 profile_cipher_unavailable`, `profile_io_failed` | Local profile runtime problem | Operator remedy, not repeated phone scans |
| `failed` + `login_poll_failed` | Result can include `serviceCode`, `retryable:false` | No raw upstream text; explicit new attempt only |
| `failed` + `login_lan_challenge_failed` | Safe `reason`, `retryable:false`, connectivity hint | Phone must reach computer on local network; deployments may not support it |
| `failed` + profile code / `auth_required` / `login_failed` | Sanitized worker mapping [N8] | Safe classified errors; re-read account before choosing login remedy |
| `500 operation_failed`, `worker_failed`, `invalid_server_response` | Generic/unclassified server failure | Do not invent a more precise diagnosis; preserve correlation metadata |

The HTTP mapping uses string/typed-error fallbacks [N15]; it is not a closed universal error enum. Do not forward arbitrary exception messages, profile paths, SQL, body text or unknown native result fields. The worker may include a safe relative `database` inventory name [N8]; omit it from normal UI and expose only in explicitly authorized diagnostics if needed.

**Disconnect** clears current validation, cancels active login and sets desired disconnected while retaining saved trust. It is not a remote logout [N5]. **Connect** starts `auto` login with QR forbidden [N9]; the manager must retain its returned operation ID rather than re-POSTing after an ambiguous response, since this route has no idempotency header plumbing. Prefer the keyed `/login-attempts` body with `allowQr:false` for manager reconnect requests.

**Logout** first commits local sign-out inhibition and a logout epoch, cancels concurrent login, and submits at most one optional remote logout. Result fields are `localCommitted`, `autoLoginSuppressed`, `credentialsRetained`, `remoteOutcome`, `reason`, `serviceCode`, `savedDeviceRevocation:"unverified"`, `historyRetained:true` [N9]. `remoteOutcome:"confirmed"` means server accepted the one logout, not proof saved-device trust was revoked; `failed` means server rejection, and `unknown` produces `state:"needs_review"`. Restart never repeats a possibly submitted logout. A successful local inhibition can coexist with unknown remote outcome.

**Forget credentials** requires explicit `confirm:true` and a distinct idempotency intent. It performs no remote request, retains history and local device identity, and reports credentials not retained [N9]. Never label it “delete account/history.” Account removal is a separate native admin endpoint with exact-ID confirmation and retained files [N2]; it should not be a first-run shortcut.

## 3. Current gateway behavior and the required supervision boundary

Observed behavior, not a proposed implementation [G1–G4]:

1. `loadConfig()` requires `WECHAT_ACCOUNT_ID`, native `WECHAT_TOKEN` and `ONEBOT_ACCESS_TOKEN` (tokens at least 16 chars). Value and `_FILE` may not both be supplied. Default native URL is loopback HTTP, gateway host `127.0.0.1`, port 5700. Current native client validates loopback HTTP/HTTPS rules and rejects redirects.
2. The entry point immediately calls `startGateway()`. It creates the native client and gateway SQLite store, verifies native `/v1/status` plus selected account, requires API v1, a nonempty `serverId` and `ownUsername`, and binds the store to `{serverId,accountId,ownUsername}` **before** listening. A new account normally lacks usable identity and fails here.
3. The code does **not** require authenticated online status just to bind/listen if an existing account already has `ownUsername`; it computes `accountOnline` separately. Do not inaccurately describe the existing check as a strict authenticated-login gate.
4. Existing readiness is `online = accountOnline && streamHealthy && backendHealthy && !halted && !closed`. `good` omits `accountOnline`, so “good” is not proof of WeChat online. SSE may reconnect with backoff; a binding/backend identity mismatch or event cursor expiry halts rather than auto-resetting history.
5. The store has metadata, peer/message mappings, outbox and send tables, not a first-run settings/admin-session schema. Binding mismatch must remain an error. Retained initial-cursor configuration seeds only cursor 0; a restart must not reset cursor/history.
6. No account creation/login/QR management methods exist in the current native client surface examined. Its request path decodes UTF-8 JSON; do not pass PNG through that helper. Add a separate bounded binary operation and a root-level provisioning client that works before account selection.

### Proposed process topology (not yet implemented)

Run a stable **manager listener + supervisor** first. It owns admin authentication, settings revisions, login-intent receipts and an optional single gateway instance. The native daemon is normally an externally supervised service, not a binary copied into this project. Never shell-interpolate user settings into `wx`, fetch/install native binaries silently, or kill a daemon discovered at an arbitrary URL. If an opt-in embedded daemon launcher is added later, record PID/serverId/ownershipGeneration and use native owner-bound shutdown; manager/gateway restart must not imply WeChat logout [N2].

```mermaid
stateDiagram-v2
    [*] --> Bootstrap: manager starts without account/native secrets
    Bootstrap --> AdminSetup: one-use local bootstrap proof
    AdminSetup --> NativeSettings: admin session established
    NativeSettings --> ProbeFailed: unreachable / unauthorized / wrong backend
    ProbeFailed --> NativeSettings: edit or retry
    NativeSettings --> AccountChoice: authenticated native identity verified
    AccountChoice --> AccountChoice: list or explicit create; canonical ID persisted
    AccountChoice --> LoginRequired: no usable authenticated identity
    AccountChoice --> GatewayReadyCheck: existing authenticated online account
    LoginRequired --> LoginActive: explicit keyed login
    LoginActive --> LoginRequired: rejected / expired / failed / cancelled
    LoginActive --> GatewayReadyCheck: success + fresh account identity check
    GatewayReadyCheck --> IdentityBlocked: stored binding differs
    IdentityBlocked --> AccountChoice: explicit new isolated database selection
    GatewayReadyCheck --> StartingGateway: settings applied + generation lock
    StartingGateway --> Running: listener/SSE/account checks pass
    StartingGateway --> GatewayFailed: bounded startup error
    GatewayFailed --> GatewayReadyCheck: deliberate retry or transient backoff
    Running --> Degraded: native offline / auth lost / stream interruption
    Degraded --> Running: same identity recovers
    Degraded --> LoginRequired: auth required and explicit operator login
    Running --> RestartRequired: settings changed
    RestartRequired --> StartingGateway: stop old instance then apply revision
```

Manager availability must not depend on completing any state after Bootstrap. Offer “Save for later” with a clear “gateway not running” state. When native is offline, expose last observed state as **stale**, never as current logged-in evidence. Keep independent states for manager liveness, admin authentication, native reachability/identity, selected account/auth/connection, gateway desired state, applied config and actual OneBot listener/SSE readiness.

## 4. Proposed manager HTTP contract

All `/manage/api/*` names below are **new design**, not native/current gateway endpoints. Prefer a separate loopback listener (for example configurable port 5701) to avoid existing OneBot `/`, HTTP actions and WebSocket route ambiguity. Serve same-origin static assets without third-party scripts. Manager API responses use `Cache-Control:no-store`, `X-Content-Type-Options:nosniff` and redacted errors:

```json
{"error":{"code":"native_unavailable","retryable":true},"requestId":"opaque-id"}
```

Use `400` invalid input, `401` no admin session, `403` CSRF/origin/authority, `404` unknown local resource, `409` transition/binding conflict, `412` settings revision changed, `429` rate limit, `502` invalid native response and `503` unavailable dependency. Safe upstream codes belong in a separate allowlisted `nativeCode`, not arbitrary error text. Never turn native unknown acceptance into success or a fresh attempt.

| Proposed method/path | Input / precondition | Output / action |
| --- | --- | --- |
| `GET /manage/` and fixed asset paths | Public shell only | No credentials/account/config embedded in HTML |
| `GET /manage/api/bootstrap` | No session; rate-limited | Only `{initialized,authenticated,csrfToken}` plus pre-auth cookie; no native location/identity |
| `POST /manage/api/setup` | Exact origin + pre-auth CSRF; `{bootstrapProof,password}`; only while uninitialized | Atomically consume locally issued bootstrap proof, store password verifier, create admin session; `201`; second setup `409` |
| `POST /manage/api/session` | Exact origin + pre-auth CSRF; `{password}` | Rotate session, `200 {authenticated:true,csrfToken}`; generic failure and rate limit |
| `DELETE /manage/api/session` | Admin + CSRF | Revoke session and expire cookie; **does not** log out WeChat |
| `GET /manage/api/state` | Admin | Redacted readiness state, freshness timestamps, revision/appliedRevision, pending operation, gateway diagnostics counts/codes |
| `GET /manage/api/settings` | Admin | Public settings + `{configured:boolean}` per secret; ETag/revision; no token/digest/password value |
| `PUT /manage/api/settings` | Admin + CSRF + `If-Match`; strict schema | Validate/persist whole nonsecret settings draft; `200 {revision,restartRequired,changedFields}`; no immediate native side effect |
| `PUT /manage/api/secrets/{name}` | Admin + CSRF + revision; `{value}` or `{clear:true}`, never both | Write-only named secret update; configured marker only; empty string not an implicit erase |
| `POST /manage/api/native/probe` | Admin + CSRF; use saved candidate revision | Check identity and credentials against configured native endpoint; return sanitized reachability, supported capabilities and granted features |
| `GET /manage/api/accounts` | Admin | Redacted account list for provisioned native authority; no profile paths |
| `POST /manage/api/accounts` | Admin + CSRF; `{id,alias?}` and local stable request ID | Create explicitly; wildcard native admin required; return sanitized record then fresh status |
| `PUT /manage/api/selection` | Admin + CSRF + revision; `{accountId}` | Persist canonical selection, check database binding; reject changing a running generation |
| `POST /manage/api/accounts/{a}/login-attempts` | Admin + CSRF + required `Idempotency-Key`; normalized LoginRequest; selected account only | Persist intent, proxy exact native POST; `202` sanitized operation + manager attempt handle |
| `GET /manage/api/accounts/{a}/login-attempts/{id}` | Admin; owned receipt and account/kind validation | Sanitized operation; no raw arbitrary `result.profile` |
| `GET /manage/api/accounts/{a}/login-attempts/{id}/qr?generation=n` | Admin; required generation; selected attempt only | Bounded `image/png`, no-store; no native credential in response/URL |
| `DELETE /manage/api/accounts/{a}/login-attempts/{id}` | Admin + CSRF | Proxy native cancel, retain terminal receipt; no logout compensation |
| `POST /manage/api/accounts/{a}/login-attempts/{id}/refresh` | Admin + CSRF + new replacement key; `{expectedGeneration}`; only pre-scan or terminal | **Composite manager action**, cancel if needed then start a new QR operation; `202` new attempt or explicit busy/conflict; never invent native refresh |
| `POST /manage/api/accounts/{a}/connect` | Admin + CSRF + key | Implement via keyed native login with `allowQr:false` (not unkeyed native connect); retain resulting receipt |
| `POST /manage/api/accounts/{a}/disconnect` | Admin + CSRF | Native disconnect; fresh account read; stop/pause gateway send readiness |
| `POST /manage/api/accounts/{a}/logout` | Admin + CSRF + key; `{confirm:true}` at manager boundary | Native one-attempt logout; return `202` operation and preserve remoteOutcome uncertainty |
| `POST /manage/api/accounts/{a}/forget-credentials` | Admin + CSRF + distinct key; `{confirm:true}` and typed account confirmation in UI | Native local forget; retain history and receipt |
| `GET /manage/api/accounts/{a}/operations/{id}` | Admin; authorized receipt and exact kind/account | Inspect logout/forget/login without exposing a generic native proxy |
| `POST /manage/api/gateway/start` | Admin + CSRF; `{revision}` | Single supervisor transition; `202` manager operation or current generation |
| `POST /manage/api/gateway/stop` | Admin + CSRF | Graceful gateway close only, no native logout |
| `POST /manage/api/gateway/restart` | Admin + CSRF; `{revision}` | Stop/await close then start applied revision; no overlapping store owners |

Do not expose arbitrary native path/method proxying, owner token issuance, daemon shutdown, filesystem selection or shell execution as generic manager operations. Manager-local gateway lifecycle operations need their own namespace/type; do not pretend they are native `NativeOperation`s. Polling is sufficient for the first release (e.g. 500–1000 ms foreground login, slower when hidden), with bounded timeouts and backoff. If adding manager SSE, authenticate by admin session, send only sanitized management events, do not share native message stream consumer/cursor/ACK ownership. Native `operation.updated` contains only ID/kind/state, so re-read the operation for generation/result [N11].

## 5. Security and persistence requirements

### Authority separation

| Authority | Kept where / scope | Must not authorize |
| --- | --- | --- |
| Local bootstrap proof | Random, one-use owner-only file, short expiry; display path, not proof, in logs | WeChat/native calls, OneBot clients after setup |
| Browser admin password verifier + session | Salted slow verifier (`scrypt` is available in Node); opaque random session ID stored hashed server-side | Direct native calls via browser bearer/query tokens |
| Native owner token | Operator-managed private secret reference; optional offline/bootstrap path only | Browser/OneBot access by token reuse |
| Native provisioning/management grant | Server-side; `accounts:["*"]`, `scopes:["admin"]` only if account creation required; alternatively per-account `read,login` | Native owner-only token mint/revoke/shutdown |
| Gateway native grant | Server-side, canonical selected account; minimum current text gateway scopes `read,send` (event ACK uses read); add scopes only for implemented features | Account login/logout/provisioning/admin |
| OneBot inbound/reverse tokens | Gateway transport secret references, preferably separate reverse token | Management login/API |

A wildcard native scoped admin is highly privileged despite not being owner: scope implication includes account login/send/admin actions. Default to an already provisioned per-account manager grant unless the operator explicitly enables provisioning. Owner-token-only minting is a native limitation [N10]; the manager cannot derive grants from a scoped admin. Do not retain owner credentials just to fake least privilege or claim a successful probe proves all required grants. Mark provisioning unavailable if actual scope is insufficient.

Security acceptance rules:

- Bind manager loopback by default and validate **configured** allowed Host/Origin, not an arbitrary incoming Host reflection. Reject DNS-rebinding hostnames, cross-site/opaque origins and ambiguous forwarded headers. For nonloopback operation require explicit trusted reverse-proxy/TLS configuration; never disable certificate checks. Native URL/probe can be an SSRF/exfiltration surface: no userinfo/query/hash/redirects, restrict allowed origins/addresses, preserve [G3] transport rules and never send a stored credential to a changed endpoint without explicit operator association.
- Admin cookie: `HttpOnly; SameSite=Strict; Path=/manage`; `Secure` for HTTPS. `__Host-` cookies require Secure and Path `/`, so use that prefix only with a compatible dedicated HTTPS listener; do not claim it works for plain HTTP loopback. Local HTTP mode must be limited to loopback, distinct cookie name, no production network exposure. Rotate after login/setup/password change; idle/absolute expiration, explicit logout and bounded session count; password changes revoke sessions.
- Require CSRF token bound to the session/pre-auth session and strict Origin verification on **all unsafe methods**, including probe, login, logout, DELETE cancel and settings. Login/setup have login-CSRF risk too. Browser navigation/image GETs use only the cookie, no state changes. No wildcard CORS; cross-origin websocket/event endpoints must not inherit OneBot query-token compatibility [G5].
- Never reuse `ONEBOT_ACCESS_TOKEN` as an admin password, native grant or session secret. A valid OneBot token must fail every management auth test. Conversely admin cookies must not authorize OneBot actions.
- Use a strict CSP (`default-src 'self'`, tightly scoped images, no third-party script), frame denial, referrer no-referrer and fixed static paths. If frontend fetches QR blobs, revoke object URLs on generation/state/account changes. Never persist PNG/base64/QR payload in localStorage, browser cache, analytics or service workers. Admin APIs expose no messages/history by default.
- Redact all secrets at input logging/error serialization boundaries. No token or digest in settings GET, HTML, logs, metrics, stack traces, status export, URLs, operation receipts or test snapshots. Sanitize unknown native result/error fields, including `profilePath`, `dataDir`, `database` and arbitrary hints; render fixed text or allowlisted codes as text, never HTML. Audit mutation **action/account opaque handle/outcome/requestId**, not request body or QR bytes.
- Rate-limit password/setup/login-creation/refresh; serialize account mutations and gateway transitions; bound JSON/PNG bytes, concurrent requests, receipt retention and polling. Preserve terminal cancellation safety. No silent terminal-receipt purge that destroys ambiguous-effect recovery.

### Settings and restart semantics

Persist a versioned manager configuration separately from canonical native profile data and from the gateway's account-bound event/send database. Proposed fields: `schemaVersion`, `revision`, native endpoint and **secret references**, selected canonical account, gateway database path, transport host/port/reverse URL, heartbeat/timeouts/capacity, desired gateway state and last applied revision. Store admin verifier/session signing material in separate private secret storage. Do not create a parallel WeChat account/auth database: native remains authoritative for authentication/profile state; manager stores only configuration and operational receipts.

- Private manager directory 0700, regular owned files 0600, no symlink/hardlink surprise, exclusive process lock and atomic temp-write/fsync/rename. Existing gateway privacy/single-store ownership protections [G4] must remain intact. Fail closed for corrupt/unsupported settings versions, preserving originals; no reset by deletion.
- Define precedence once: explicit environment/CLI overrides > persisted settings > defaults. A `_FILE`/value conflict remains invalid [G1]; show overridden fields as read-only/source-marked. Do not write `.env` from the UI or echo environment secrets. With no manager settings, preserve existing headless environment-only mode or offer an explicit manager mode; don't silently change deployments.
- Saving is not applying. Return changed keys and restart requirement. Manager UI/theme/session limits may reload independently; native URL/token/account, OneBot listener/reverse config, capacity/timeouts and gateway DB changes require a serialized gateway recreation for the first implementation. Never mix an old SSE/native client with new account credentials in one running instance.
- Maintain `{desiredRevision,appliedRevision,generation,state,lastSafeError}` and an exclusive supervisor transition lock. Stop/abort startup, await existing `close()` and store lock release, then start exactly one new gateway. Reject concurrent start/restart/select attempts with conflict. Keep manager reachable if bind fails, native is offline or config invalid. Automatic transient-native retries use bounded backoff and stop on auth/scope/identity/cursor errors; no automated QR generation.
- Never rewrite a gateway DB binding when changing server/account/ownUsername [G4]. Use a distinct private DB selected with explicit confirmation. Preserve all old outbox, IDs, send intents, cursor and uncertain outcomes; no “reset database to fix login.”
- On manager restart, validate config/references, expire or securely restore admin sessions by documented policy, recover intent receipts, probe native and re-read pending operations. Native restart leaves old login interrupted [N11]. Do not auto-POST a fresh QR or repeat uncertain logout/send; reconcile same-key intent first. Desired gateway running may resume only after identity and account gates pass.

## 6. First-run UI acceptance and implementation checklist

The initial UI should have these complete, accessible panels:

1. **Admin setup/login:** bootstrap proof/password form, confirmation and password visibility controls, fixed validation text, lockout/rate-limit feedback, logout. Explain admin logout vs WeChat logout. No native/OneBot secret required to render setup.
2. **Native connection:** endpoint, write-only secret input/reference, masked configured indicator, save/probe controls, capabilities/status, safe errors, last-checked timestamp. Distinguish native unavailable/unauthorized/forbidden/unsupported identity.
3. **Account choice:** list existing canonical account IDs/aliases and online state, explicit create form, select and persisted binding summary. Explain fresh-managed-account compatibility limitation before creation. Disable mutations if manager lacks native authority.
4. **WeChat login:** saved-device/auto/QR selection, advanced bounded timeout/refresh settings, start/cancel, PNG on white background with no distortion/filters, generation label, countdown, scan and phone-approval instructions, LAN reachability notice, busy/retry/terminal error handling. Disable New QR after scan/authenticating; require a deliberate new attempt after expiry/rejection/failure. Restore the same attempt on reload.
5. **Gateway setup/status:** inbound host/port/token and optional reverse URL/token (write-only), private data location/binding, save vs apply, desired/applied revision, start/stop/restart, listener/account/SSE readiness separately. No message send button is necessary to verify setup.
6. **Recovery/maintenance:** connect/disconnect/logout/forget with accurate consequences and confirmation; logout remote outcome and history retention; credential rotation/re-entry; no account/history deletion shortcut. Errors do not discard forms or reissue operations. Keyboard focus, status announcements, high contrast, mobile-safe QR sizing and absent/expired image placeholders are required.

Implementation units (proposed, no source changed here):

- [ ] Separate manager entry point/listener and process supervisor; make first-run possible with no account/native settings.
- [ ] Versioned private settings, secret references, revision CAS and override provenance; no native/gateway settled-state duplication.
- [ ] Admin bootstrap/password/session/CSRF/Origin middleware independent of OneBot/native auth.
- [ ] Root provisioning client and account-specific login client; extend safe transport with validated operations and bounded binary PNG, not unrestricted proxying.
- [ ] Durable normalized login/logout/replacement receipts; exact key replay; unknown-acceptance recovery.
- [ ] Operation/account/generation-fenced UI model; native result allowlist and countdown/QR race handling.
- [ ] Supervisor generation lock, identity binding, graceful restart and stale-status reporting; preserve current gateway durable-cursor/outbox/send invariants.
- [ ] Redacted diagnostics/security audit records and frontend accessibility.
- [ ] Tests below and explicitly limited release claims before enabling real phone verification.

## 7. Deterministic tests and verification limits

Existing `test/fake-native.js` is a loopback synthetic HTTP/SSE fixture with one already-online account, status failures, event ACKs and one-attempt sends [G6]. It does **not** implement account provisioning, login operations or PNG generation. Extend it or add a separate manager fake; don't make tests contact a real native daemon by fallback. Use temporary private directories/SQLite and synthetic credentials. No production account or official profile copy is needed.

### Required fake-native scenarios

Use an explicit scriptable operation scheduler/fake clock or manual transition API, request barriers and request counters; avoid flaky real-time sleeps. Each test specifies exact method/path/body/header/response and proves absence of extra native side effects.

| Area | Deterministic fixture / assertion |
| --- | --- |
| Empty first run | Manager listens before secrets/account exist; login/setup works; gateway is not constructed or DB-bound prematurely |
| Bootstrap/admin | One-use proof, parallel setup loser, wrong password, hash/verifier privacy, session rotation/expiry/logout; OneBot/native tokens rejected as admin |
| Native probe | Connection failure, 401, scope 403, invalid JSON, simulator/wrong product/backend/API, redirects, oversized body, TLS downgrade/URL userinfo/SSRF address rejection; no token escapes |
| Account create | Stable chosen ID, allowed regex/alias, wildcard-admin denial, duplicate click, lost POST response and GET reconciliation, response account record vs status distinction |
| Login intent | Full default body and normalized key persisted before I/O; same key/body returns one native operation; changed body conflict; response lost then exact replay, not fresh key |
| Ordinary QR | `starting -> awaiting_scan(g1) -> awaiting_approval -> authenticating -> succeeded`; verify exact paths, MIME/PNG bounds/no-store, account/kind identity checks and fresh account gate before gateway start |
| Saved login | Active resume success without PNG; saved-device approval with `qrAvailable:false`; saved-only `needs_login`; no fake QR constructed |
| Auto refresh | Expiry before scan produces generations 1–4 at default budget; mode manual/max0 stop; total attempt deadline does not reset; late scan prevents replacement |
| Generation race | Delay g1 image response, publish g2, then finish g1; UI discards old response. Native 409/404 triggers operation re-read, no fresh login. Simulate check/read race and post-fetch operation mismatch explicitly |
| Transport retry | Same attempt/generation retained during `temporary_transport_failure`; manager/native outages do not create extra POSTs or declare terminal failure |
| Cancel | Cancel starting/scan/approval; repeat cancel terminal; late success/update cannot resurrect cancelled UI; authenticating warning and account re-read; lost DELETE response reconciled, no compensating logout |
| Manual New QR | Explicit pre-scan replacement, distinct key, busy cleanup window, expected-generation conflict, prohibit approval/authenticating replacement; double click yields one replacement |
| Failure/restart | Phone rejected/expired; deadline; LAN failed; sanitized profile failure; unknown future state; manager reload restores same receipt; native interrupted op fails without replaying network task |
| Disconnect/connect | Trust-retained disconnect; keyed saved-only reconnect; no QR hidden side effect; no native daemon restart masquerading as reconnect |
| Logout/forget | Required key/confirm, local inhibition despite remote unknown, needs_review retained, same-key no second remote call, restart no replay; forget keeps history/device and never submits remote logout |
| Supervisor | Wrong/missing identity blocks gateway only, not manager; double start/restart; stop during startup; port occupied; one DB owner; changed binding halts; no DB clearing; revision CAS/override markers; save does not apply |
| Durability | Atomic settings crash recovery, corrupt schema fail closed, symlink/permission rejection, prior gateway cursor/outbox/send state retained across manager restart |
| Security | All unsafe verbs require session+CSRF+allowed Origin; Host/rebinding defenses; query token rejected for manager; cross-site images/frames/cache/referrer/CSP; secret-marker scans of logs, HTML, JSON and receipts |
| Existing gateway regression | Incoming event persistence before ACK, cursor replay gaps, uncertain sends never retried, status semantics and transport auth unchanged |

The native source already contains a saved-only same-key operation test and changed-body conflict test [N15], operation restart recovery [N11], cancellation fencing [N5–N7], logout synthetic tests [N9], and a terminal QR pixel-grid fixture [N14]. These are source evidence of intended behavior, **not tests executed for this report**.

### Validation performed for this research artifact

- Source-only inspection of the paths/line ranges above, native commit/status read and report structural/evidence checks. The report's fenced blocks balance, both state diagrams are present, and all 28 evidence-map file/range references resolve to existing files and valid source lines.
- No code compilation, dependency installation, containers, account mutations, native login, phone scan or browser tests.
- `npm test`, `npm run check` and `npm run test:container` are project delivery gates [G6]; **not run for this documentation-only task**. They should be run after the manager implementation, locally and against fake services. No remote compilation is authorized.

### Real phone scan acceptance is a separate, explicitly authorized activity

A fake PNG verifies transport/rendering/version handling, not that WeChat accepts its QR payload, recognizes a device, admits a profile or permits LAN traversal. `FEATURES.md` records controlled official-profile/native login evidence but limits initial fresh-profile scope and says conditional LAN challenge acceptance/routing remain unverified [F1]. Neither capability flags nor existing tests justify “works with every fresh WeChat account,” universal saved-device lifetime, ARM64/live phone equivalence, or official-client rendering compatibility.

A future phone verification must use an explicitly approved isolated test account/profile, a stopped official app and one profile writer, locally built artifacts, a documented reachable phone/computer network, and no test messages unless a destination is separately confirmed. Record only redacted operation states, generation changes, timestamps and sanitized errors; do not retain QR images/payloads, tokens, credential files or account identifiers in public evidence. Verify scan -> approval -> authenticated account identity -> gateway readiness independently, plus cancel/reload/expiry/reconnect/logout consequences; human observation must confirm phone prompts. Report LAN failures, incomplete approval, profile-admission errors and any untested restart/architecture cases as limitations, not UI bugs proven fixed by fixtures. This task did not authorize that activity.
