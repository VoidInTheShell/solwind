# Management backend implementation

This is the independently implemented backend for `docs/management-contract.md`, not a port of another product. It uses built-in Node APIs and the existing gateway/network modules. It does not install or embed a native daemon, read production credentials, operate a browser, log into WeChat, or send a message.

## Integration API and ownership

```js
import { startManager } from './src/manager.js';
const manager = await startManager({
  dataRoot: './data',
  // Optional: host, port, bootstrapToken, webRoot, env, log, signal.
});
console.log(manager.address()); // Node TCP address object; no credentials.
await manager.close();         // Idempotent; also supported through AbortSignal.
```

- Default listener is `127.0.0.1:5088`. It starts before native configuration/account/login and serves the local production `webui/dist` bundle plus same-origin `/api/*`.
- Explicit options `host`/`port`, `MANAGER_HOST`/`MANAGER_PORT`, and mapped existing `WECHAT_*`/`ONEBOT_*` deployment overrides lock their fields. Root CLI/build/container integration remains coordinator-owned; existing headless entry points are unchanged by this worker.
- `bootstrapPath` is additional server-side integration metadata identifying the generated private bootstrap file when setup is incomplete. Its value is a file path, never the token. No read API returns the bootstrap proof.
- `inspect()` returns only manager lifecycle/revision/listening facts. Tests may inject `startGateway`, `now`, `monitorIntervalMs` and `allowEphemeralPorts:true`; normal CLI does not expose these as unauthenticated development bypasses.
- `webRoot` is a trusted deployment path, not a browser-editable filesystem setting. There is no Vite/dev server proxy or arbitrary file-read endpoint.

### New modules

| File | Responsibility |
| --- | --- |
| `src/manager.js` | HTTP/static security, contract routes, sanitized diagnostics, serialized lifecycle supervision |
| `src/manager-storage.js` | Private files/directories, atomic fsync/rename, single-manager ownership and safe errors |
| `src/manager-settings.js` | Settings schema adapter, per-ID secret merge/redaction, revisions, environment/deployment locks |
| `src/manager-preferences.js` | Complete separately revisioned cosmetic preferences and strict validation |
| `src/manager-auth.js` | Bootstrap/password verifier, opaque HttpOnly sessions, CSRF, failed-login throttle |
| `src/manager-native.js` | Separate bounded native administration HTTP/PNG client; no changes to `NativeClient` |
| `src/manager-login.js` | Persisted normalized login intent, native identity fence, QR/cancel/refresh/create reconciliation |
| `test/manager*.js` | Only synthetic native HTTP/SSE fixtures and isolated backend tests |
| `scripts/manager-fixture.js` | Temporary local visual-QA service; prints URLs and bootstrap file path, not credentials |

`src/settings.js`, gateway, transports, store, `src/index.js`, root package/CLI/container files and frontend are owned by other workers/coordinator and are not modified by this backend implementation. The settings seam imports `validateSettings`, `createDefaultSettings`, `settingsToGateway` and `NETWORK_LIMITS` with the same authoritative `dataRoot`.

## Authentication and storage

Manager files live in `<dataRoot>/manager/`; parent paths must be symlink-free, the data root and manager directory private/owned (0700), regular files 0600 and non-hardlinked. Writes use a fresh exclusive temporary file, file fsync, rename and directory fsync. A live manager lock is never stolen. Stale-owner recovery is serialized by a separate exclusive recovery guard and checks process identity; unknown/corrupt/abandoned lock records fail closed for manual inspection. No automatic history/outbox/database cleanup exists.

| Private file | Meaning |
| --- | --- |
| `settings.json` | Version 1 desired settings, secrets and optimistic revision; never readable as static content |
| `preferences.json` | Independent appearance/layout/log-display revision |
| `auth.json` | Salted scrypt password verifier; no password, cookie or bootstrap plaintext |
| `bootstrap-token` | Generated random first-run proof, deleted after setup; absent when an external token was supplied |
| `login.json` | Login/account-create operational receipts and normalized bodies, not account credentials or PNGs |
| `owner.lock` | Exclusive process identity/nonce; not authentication authority |

Native/OneBot transport secrets are private at rest, not encrypted by an invented key stored alongside them. OS filesystem ownership remains the confidentiality boundary. Protect backups and mounted secret files accordingly. The password uses asynchronous scrypt (N32768/r8/p1) with random salt; login session IDs are random 256-bit values, stored only hashed in memory, with 30-minute idle/24-hour absolute expiry and a maximum of 32 sessions. Sessions do not survive restart. Password change revokes all sessions. Five failed attempts per TCP peer trigger a 15-minute throttle; forwarded-IP headers never confer trust.

Browser admin sessions, native API tokens and OneBot tokens are separate authorities. Cookies are HttpOnly, SameSite Strict, Path `/`; this implementation is a plain HTTP listener, so Secure cookies/direct TLS are not falsely advertised. Use local trusted access. There is **no configured HTTPS/trusted-proxy authentication mode** in this delivery; capability output identifies manager TLS as unavailable. Host is restricted to the actual configured loopback/listener authority and port, and Origin must match that HTTP origin; arbitrary forwarded host/proto headers do not override it. With an explicit `0.0.0.0` listener, the numeric IPv4 address in the trusted TCP socket's localAddress is also accepted for that connection, allowing direct LAN-IP access without authorizing arbitrary DNS names or other interfaces. Configuring `0.0.0.0` is not a TLS setup or permission to accept arbitrary Host headers.

All authenticated unsafe methods require `X-CSRF-Token` bound to the session. Setup/login also require exact same-origin browser Origin (no absent/opaque/cross-site Origin); they do not accept native/OneBot bearer tokens. Public `/api/session` reports only authentication/setup booleans. JSON/errors are no-store and fixed-message; logs contain only bounded timestamp/level/code/id entries. Tokens, password, bootstrap proof, raw upstream exceptions, message bodies and arbitrary native profile/result fields are not returned. Static traversal and symlink escapes are rejected; fixed MIME types, nosniff, frame denial, no-referrer and CSP restrict the local bundle. Inline style is permitted for application presentation, not inline scripts.

## Settings, saved/effective state and runtime

All routes in the management contract are implemented, including config/apply/status, capabilities/logs, accounts/test, admin lifecycle and independent preferences. There is no generic native proxy. The manager deliberately does not expose remote logout/forget/account-delete/update executors, downstream SSE, arbitrary CSS/JS, remote wallpaper fetch, phantom self-message reports, native binary management or database reset.

Settings GET returns redacted `config` and per-secret `secretState` (`configured`, `source`, `fallback`), deployment `lockedFields`, saved `revision`, runtime `effectiveRevision`, `restartRequired` and safe `applyErrors`. Secrets are always `""` on read. Empty secret input preserves the old value by stable endpoint ID; `null` explicitly clears an optional secret, never an enabled listener's required token. New/changed native or outbound credential target requires explicit credential re-entry/clear instead of silently forwarding the old secret to another destination. Environment `_FILE` and direct-value conflicts fail closed, file input strips one final newline, source paths/contents are not returned, and environment values are not copied into saved JSON.

Preferences fully validate all contract fields: appearance mode/accent/sidebar/density/radius/scale/fonts/motion/contrast/background/time/poll interval, ordered widget/navigation visibility/default route and log display fields. Original gradient allowlist is `aurora`, `ocean`, `dusk`; no remote font/image/CSS execution. Dashboard poll zero changes presentation reads only. The frontend retains essential navigation/logout access.

PUT validates the complete candidate and its revision before atomic persistence. Stale revisions are HTTP409. Saving without apply never stops/starts/rebinds runtime, and also disarms automatic application of that new saved revision. Apply closes the old gateway fully, probes native identity and selected account, and starts at most one generation. Returned `saved` and `applied` are separate; an occupied port/binding mismatch/native outage leaves the manager reachable and saved settings intact. Failed topology startup is visible and is not automatically retried behind the operator's back.

Manager host/port edits are saved for next process start; current bound address remains separately reported. `effectiveRevision` refers to the successfully applied gateway settings, so a manager-only bind change can remain restart-required even when gateway application succeeded. Stopping the gateway never logs out WeChat or deletes the database. The original gateway database binding check is preserved: changing server/account/username cannot silently rebind an existing DB.

When `autoStart` is enabled and application/login was explicitly requested, a bounded read-only monitor rechecks native status/account and the recorded operation. It starts the gateway only after `succeeded` **and fresh authenticated+online own identity**, or a previously provisioned authenticated account when no login intent exists. It never creates/retries a native login mutation. Explicit stop/disconnect/local logout suppress automatic startup until another explicit apply/start/login action. A failed actual topology generation is not continuously retried. Native availability can recover through read-only probes; existing running gateway owns its SSE/reconnect behavior. Halted identity/cursor states remain blocked.

## Exact native login behavior

- The separate native admin client validates the native product/backend/API/capability identity. Account CRUD uses canonical local account IDs, not OneBot numeric IDs or guessed usernames. Read/send-only tokens produce a visible permission error; the manager never auto-mints stronger authority.
- `/api/login/start` normalizes the exact contract body and persists request ID/body/account/backend identity **before** POSTing `/v1/accounts/{a}/login-attempts` with the same Idempotency-Key. Repeated known IDs use GET; unknown acceptance stays visible after restart and GETs do not retry. Only explicit same-requestId retry replays the original POST/key; changed body/authority is rejected.
- Receipts are bounded to 128 login intents and 128 stable account-create intents. At capacity the API refuses additional mutations rather than silently dropping uncertain recovery records. An offline administrative archival/migration tool is not included. Account creation records a generated stable ID; subsequent reconciliation after lost response uses GET of that ID, never another create POST.
- Operation and account identities are checked at every boundary, output result fields are allowlisted, and terminal cancellation is fenced against late inconsistent updates. An unknown native state is visible but cannot be mistaken for success or a safe new mutation.
- QR GET requires the exact observed attempt ID and generation, valid awaiting state and unexpired challenge, validates bounded PNG MIME/signature/dimensions, and re-reads operation after retrieval to drop raced generation/state. It never returns a JSON/native error as an image or stores PNG bytes. The upstream check/PNG-read race cannot be made fully atomic without native changes; this re-read narrows, not eliminates, that documented native limitation.
- Native auto-refresh may advance generations1–4 before scan. Manual refresh is a separate explicit cancel-then-new-intent flow; approval/authenticating cannot be silently replaced. A lost cancel response does not automatically re-DELETE or create another operation: reconcile recorded state first. Pending replacement keys are retained, including native cleanup/busy results.
- Browser/countdown expiration hides QR but does not forge a native terminal state. Native restart interruption stays failed/operation_interrupted; no old QR task is resumed. Cancel warning flags are retained and account status is rechecked, not converted to server revocation. Confirmed local logout stops the gateway first, calls only native logout-local and retains history/trust semantics.

## Synthetic browser QA fixture

Run locally from the repository root after the coordinator/frontend owner produces `webui/dist`:

```sh
node scripts/manager-fixture.js
```

The process creates a private temporary data root and a separate synthetic native HTTP/SSE server. It prints JSON with `managerUrl`, `nativeUrl`, `transitionUrl` and **bootstrap file path only**, plus this documentation path. On SIGINT/SIGTERM it closes manager/native services and removes only its own temporary root. Do not stop another worker/coordinator's running fixture.

Synthetic authentication handling, **never real credentials**:

1. The browser operator reads the generated `bootstrapFile` locally and enters its proof in the first-run form. The proof is not printed by the fixture or exposed by an API.
2. A documented disposable password may be `Synthetic-manager-password-42!` (also `FIXTURE_PASSWORD` in `test/manager-fake-native.js`); it is a public test constant, never a production default.
3. Native settings use the printed `nativeUrl` with disposable token `synthetic-manager-native-token-only` (`FIXTURE_NATIVE_TOKEN`). Select existing `fixture-account` or create a synthetic account. All data/identities are fake.
4. Login POST yields an issued **synthetic visual grid** PNG. It is intentionally not a WeChat login payload and must not be scanned by a real account. UI instructions about real phone approval are exercised only as presentation.
5. The operator can advance the latest fake attempt through the protected transition URL with a local synthetic request. A body such as `{"state":"awaiting_approval","result":{"qrGeneration":1,"qrAvailable":true,"expiresAt":<future Unix seconds>,"lanChallenge":"waiting_for_phone"}}` tests approval/LAN state. Use `{"state":"expired"}`, `{"state":"rejected"}` or `{"state":"failed","result":{"code":"operation_interrupted"}}` for terminal outcomes.
6. `{"state":"succeeded","result":{"method":"approved_login"}}` deliberately updates the fake account authenticated+online. It is a test transition, **not a phone scan or proof of live WeChat compatibility**. `{"online":false}` simulates an offline account without issuing any send.

The transition endpoint is `/__fixture/transition` on the **synthetic native port only**, requires `Authorization: Bearer` with the synthetic native token and JSON POST, and is never implemented by production manager/native routes. It accepts optional `id`; otherwise it uses the latest fake attempt. No unauthenticated fixture control exists on the manager port.

## Verification and remaining limits

New tests use only temporary private files/SQLite and synthetic loopback native HTTP/SSE. They cover first-run availability, independent authentication, cookie/CSRF/Host/Origin/throttle/password revocation, revision/secret merge/env-file provenance, all preference groups, static escapes/private ownership, exact login request/key/QR/version races/cancel/refresh/expiry/success, forbidden/native malformed responses, create reconciliation, restart unknown acceptance/no automatic mutation retry, actual bind failure cleanup, AbortSignal ownership release and read-only successful-login autostart. Original headless/network regressions remain in the full test run.

No browser/shared session, production account/login/send, remote compilation or upstream source modification was performed. Real phone/LAN/profile acceptance is explicitly unverified; source capability flags and the synthetic success transition cannot establish it. Local `npm test` passed all 118 tests, including 12 manager scenarios, and `npm run check` passed syntax/whitespace validation. Coordinator-owned production-bundle/CLI/container/browser gates must be run separately against their final artifacts; this worker did not run the container smoke to avoid racing the coordinator's shared local image tags.
