# D4 bundled-client verification

Executed 2026-11-30. All gateway traffic used synthetic in-process HTTP/WS peers;
no real daemon, login, message or deployed framework was contacted.

## Distribution and dependencies

Each adapter imports its committed `_vendor/wechat_onebot_client` using relative
imports. `adapters/sync-client.py` copies the library without changes, including
`py.typed`, and supplies a version/source README and MIT notice. The private copy
is inside Hermes' Git installation subdirectory and both release ZIPs.

Only bounded index dependencies remain: `websockets>=15.0,<18.0` and
`httpx>=0.27.0,<1.0.0`; MaiBot also retains `maibot-plugin-sdk>=2.19.0,<3`.
Hermes checks these runtime packages instead of looking for a globally installed
client. The library's only modification is its websockets upper bound.

## Executed checks

Framework sources were disposable archives of the exact upstream revisions in
[README.md](README.md). Fresh venvs used uv 0.13.10 and the checked-in CI script;
the script did not install the standalone client. All three fresh environments
also passed `find_spec("wechat_onebot_client") is None`.

| Check | Result |
| --- | --- |
| `adapters/test-adapter.sh hermes …`, Python 3.14.10 | 18 passed |
| `adapters/test-adapter.sh astrbot …`, Python 3.12.3 | 21 passed, 4 upstream warnings |
| `adapters/test-adapter.sh maibot …`, Python 3.12.3 | 15 passed, websockets 17.4 |
| Library tests with websockets 17.0 | 29 passed |
| Library tests with websockets 17.4 | 29 passed |
| Real offline Hermes `plugins doctor <plugin> --ci` | discovery, manifest, import, registration passed; 4 tools, no warnings |
| Sync script, `git diff --exit-code -- adapters`, untracked-file check | passed after implementation commit |
| Release ZIP generation and byte comparison | every client source file and MIT notice present in both ZIPs |
| `bash -n`, actionlint for both adapter workflows, `git diff --check` | passed |
| Server `npm ci`, `npm run typecheck`, `npm run check` | passed; 147/147 config keys, 42/42 observables |
| Server default `npm test` | 253 passed, 1 failed in each of three runs; details below |
| Server `npm test -- --test-concurrency=1` | 254 passed, 0 failed |
| Web `npm ci`, `npx tsc --noEmit`, `npx vite build` | passed; existing bundle-size warning |

Each adapter has a fresh-process import regression that explicitly blocks the
top-level client package and loads the plugin and its own private client.
Existing fake-peer coverage exercises transport, auth, native identities,
capabilities, sends, stable keys, media and 1504 reconciliation using those copies.

Initial sandbox attempts failed because local socket binding / esbuild execution
were restricted; completed runs above used sandbox escalation. An attempted CI
rerun with an existing venv stopped at uv's existing-environment refusal; final
adapter runs used new venvs. No environment override was added to the runner.

The default parallel server suite did not stay green: the first run failed the
intake-throughput rate assertion; the second failed panel-f3 debug-send stages
(`submitting,failed` instead of `submitting,inflight`); the final run failed
panel-c8 member-avatar refresh (404 instead of 200). Each had 253/254 pass, while
a serial full run passed 254/254. These results suggest scheduling sensitivity
but do not establish the cause; no server source was modified or failure hidden.

## Limits and design differences

Distribution changes from the older design's separately installed shared package
to identical private copies, as explicitly requested by D4. No protocol behavior
or shared contract changed. Only the justified dependency range changed under
`clients/python`; no server/web source changed.

GitHub Actions, release publication and live framework installation were not run.
Fake-peer tests and offline doctor do not establish deployment/recipient delivery.
Older per-plugin D2 reports are historical; current installation is in each
README/SETUP/ENABLE guide. Implementation commit: `c7865ac`; the verification
commit is listed in the worker completion receipt.
