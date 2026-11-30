# INT-1 runtime integration evidence

The process entry is `cd server && node src/index.ts` (`npm start` adds optional `.env` loading). Set `SOLWIND_DATA_DIR` for the single private data directory; the new ConfigStore configuration and panel bootstrap namespace are authoritative. Prototype configuration, database and password are not imported.

The composition loads ConfigStore, opens ContractStore, binds the first native identity, derives or uses the configured consumer, runs one Intake and separate endpoint delivery loops, shares the traced dispatcher/media service with the panel, publishes sanitized state/log/activity, and purges expired store records daily. Managed supervision retains token provisioning and child identity checks; headless omits managed process fields. Zero payload limits are resolved from native capabilities, and listeners using automatic limits wait for those capabilities if the daemon is unavailable. Media token encryption keys persist privately across process restarts. ConfigStore supplies hot-only snapshots; changed deliveries are recreated and restart-required settings remain reported.

## Executed checks

Node v24.22.3. Baseline at task start: **275 tests, 275 pass, 0 fail**. After prototype removal and merging B2, C1 web, P3 and the coordinator createAccount contract: **183 tests, 183 pass, 0 fail, 0 cancelled, 0 skipped**. Counts differ because prototype suites were removed and new module/E2E suites were added; removed files and reasons are listed below.

Required server command chain, passed on final source:

```sh
cd server && npm ci && npm run typecheck && npm run check && npm test
```

Summary: config parity 146/146 keys, tree 146, observables 42/42, mismatches 0; Syntax and whitespace checks passed. `git diff --check` passed. Tests needing loopback/private SQLite process locks ran outside the restricted sandbox; the first sandbox baseline failed from environment restrictions and was rerun successfully.

Merged web source was not edited by this worker. `cd web && npm ci && npx tsc --noEmit && npx vite build` passed; Vite emitted its existing large-chunk warning and npm reported one high advisory without dependency changes.

Focused composition E2E output (included in final full suite):

```text
✔ real composition: bootstrap, isolated fanout, WS send, media, state and durable restart (1437.528872ms)
✔ process crash window: restart re-ACKs persisted cursor without another HTTP delivery (881.215836ms)
✔ unavailable daemon leaves the panel usable and restart-only configuration unapplied (164.273358ms)
✔ managed first run creates its configured account through the shared NativePort before QR login (1317.854914ms)
```

The E2E exercises panel password bootstrap, state SSE and overview, a catchup text event delivered once to both forward WS and HTTP POST, WS send_group_msg reaching upstream with `fixture_ws:fixture-key#0`, image bytes through the panel media route, a retained media link after runtime restart, offline HTTP backlog with continuing WS delivery/ACK, an actual node-process restart after persisted-before-ACK failure with no second POST, unavailable upstream unknown/paused state, restart-only config reporting, and the real supervisor launching a fake daemon that creates an initially missing account and serves a QR. Tests never contact a real daemon or send/login to WeChat.

Actual CLI smoke command:

```sh
cd server && node scripts/runtime-smoke.js
```

This launches `server/test/support/fake-agent-wechat/cli.ts` privately, prepares fresh synthetic config and starts `node src/index.ts` twice with graceful process shutdown between runs. Output (timestamps omitted):

```json
{"source":"pipeline","level":"info","text":"solwind_started"}
{"source":"pipeline","level":"info","text":"solwind_started"}
```

`Solwind process startup/restart smoke passed (fake-agent-wechat CLI).`

Container smoke: **attempted, not passed**. `cd server && npm run test:container` failed before build with `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`. No real bundled-daemon image smoke was run. Dockerfile/build contexts and smoke commands now reference the new entry and web/dist; full Docker/compose environment and healthcheck migration remains the separate deployment task. Existing compose environment knobs/healthchecks still describe the prototype and must be replaced there.

## Small module changes / decisions

- Coordinator supplied NativePort.createAccount and ContractNative implementation on dev after the missing first-run managed account operation was reported. Runtime follows account GET → 404 → create explicit configured ID → account GET; uncertain creation results are reconciled by reading. No private contract or durable intent variant was added.
- Intake accepts configured consumerName and first-cursor mode; the fallback consumer uses a once-created private db-id. Initial newest is applied only before the first durable cursor. Filtered committed messages produce metadata-only endpoint logs.
- ContractNative normalizes native account connection `online` to the dispatcher’s existing `connected` representation at the boundary.
- Supervisor readiness uses authenticated fetch directly instead of retaining the old manager client, keeps PID/data-directory/server identity checks, and distinguishes unavailable HTTP responses from a positive identity mismatch. ConfigStore resolves the schema’s display string for bundled wx into the concrete bundled executable path, and accepts an empty consumerName for the requested stable fallback.
- Delivery exposes a metadata-only outcome hook; transport imports its response type from the shared OneBot contract. ContractStore adds live read metrics, endpoint ledger metrics and hot retention setters without changing the shared schema.
- MediaService accepts a persistent encryption key. Runtime strips the derived `/media/` suffix when passing its origin to B2, whose service appends `/media/` itself. Dispatcher, inbound converter and panel route share that service.
- Panel endpoint create/PATCH now use the same runtime snapshot mapper as endpoint GET/state publication, as requested by the coordinator. Shared traceNativePort recorder is used for actual dispatcher invocations.

Limits: gateway logs remain the panel module’s process-local ring; activity intentionally contains sanitized metadata with payload=null. State publication follows intake activity plus configured periodic native status polling rather than a second SSE/ACK consumer. RuntimeMetrics inbound count is distinct retained outbox cursors (fully filtered traffic is represented by filtered endpoint logs), forwarded count is accepted endpoint deliveries; it is not a complete durable upstream-message census. Media-cache figures remain zero because B2 adds no separate cache. Only available observables are populated; parity proves schema alignment, not collection of all 42 metrics. Native custom-CA configuration and full upstream account-settings application are not added by this composition; those settings need follow-up if used. Daily purge timing, every supported codec, real WeChat behavior, and the container image are not claimed accepted by these fake-only checks.

## Removed prototype tests

- `gateway.test.ts` — Prototype startGateway composition; replaced by solwind-e2e and contract pipeline tests.
- `lifecycle.test.ts` — Prototype action/store lifecycle; contract intent and dispatcher suites remain.
- `manager-client.test.ts` — Old manager native client and login/API contract removed.
- `manager-inbox.test.ts` — Old manager inbox projection removed; new panel API and B2 resource/media suites cover the replacement.
- `manager-lifecycle.test.ts` — Old manager settings/login/process composition removed; supervisor tests retained plus managed composition E2E.
- `manager.test.ts` — Old manager routes and password namespace removed; new panel-server/session suites remain.
- `message-category.test.ts` — Legacy config/preferences adapter assertions; message/category runtime module retained and contract tests cover new policy.
- `metrics.test.ts` — Prototype sqlite/gateway metrics; new contract store metrics and composed overview exercised in E2E.
- `network-gateway.test.ts` — Prototype network composition; replaced by independent contract endpoint E2E.
- `network-group.test.ts` — Prototype global outbox/network group removed; independent delivery tests retained.
- `settings.test.ts` — Prototype settings/environment schema removed; ConfigStore suite retained.
- `store.test.ts` — Prototype SQLite schema removed; store-contract suite retained.

`manager-fake-native.ts` was deleted with its removed manager consumers. Native transport/media/error tests remain; only old ManagerNative assertions were removed from native.test.ts.

## Deleted files

- `server/scripts/manager-fixture.js`
- `server/scripts/manager-runtime-smoke.js`
- `server/scripts/manager.js`
- `server/scripts/relogin-path-check.mjs`
- `server/src/actions/dispatcher.ts`
- `server/src/config/environment.ts`
- `server/src/config/legacy-preferences.ts`
- `server/src/config/legacy-settings.ts`
- `server/src/config/legacy.ts`
- `server/src/native/manager-client.ts`
- `server/src/panel/legacy-inbox.ts`
- `server/src/panel/legacy-server.ts`
- `server/src/panel/login.ts`
- `server/src/runtime/client.ts`
- `server/src/runtime/gateway.ts`
- `server/src/store/sqlite.ts`
- `server/src/transport/group.ts`
- `server/test/gateway.test.ts`
- `server/test/lifecycle.test.ts`
- `server/test/manager-client.test.ts`
- `server/test/manager-fake-native.ts`
- `server/test/manager-inbox.test.ts`
- `server/test/manager-lifecycle.test.ts`
- `server/test/manager.test.ts`
- `server/test/message-category.test.ts`
- `server/test/metrics.test.ts`
- `server/test/network-gateway.test.ts`
- `server/test/network-group.test.ts`
- `server/test/settings.test.ts`
- `server/test/store.test.ts`
- `server/webui/build.mjs`
- `server/webui/dom-smoke.mjs`
- `server/webui/package-lock.json`
- `server/webui/package.json`
- `server/webui/src/index.html`
- `server/webui/src/lib/api.js`
- `server/webui/src/lib/config.js`
- `server/webui/src/lib/dom.js`
- `server/webui/src/lib/format.js`
- `server/webui/src/lib/log-view.js`
- `server/webui/src/lib/message-filter.js`
- `server/webui/src/lib/shell.js`
- `server/webui/src/lib/state.js`
- `server/webui/src/main.js`
- `server/webui/src/styles/base.css`
- `server/webui/src/styles/components.css`
- `server/webui/src/styles/views.css`
- `server/webui/src/views/account.js`
- `server/webui/src/views/auth.js`
- `server/webui/src/views/client.js`
- `server/webui/src/views/logs.js`
- `server/webui/src/views/onebot.js`
- `server/webui/src/views/online.js`
- `server/webui/src/views/overview.js`
- `server/webui/src/views/settings.js`

## Commits

- c813c64 — compose contract runtime and retire prototype core.
- 3740e67 — merge coordinator dev (B2 and C1 web).
- 9da15a5 — integrate shared media/panel streams, update packaging entry and add process recovery tests.
- 3f574ba — merge P3 and wire requestTimeoutMs.
- 37aaa03 — merge coordinator’s shared createAccount contract.
- 8bf7290 — provision managed accounts through the shared port and test fresh managed QR flow.
- Evidence report commit follows this list. No push or merge into dev/main was performed.
