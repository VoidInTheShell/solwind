# Bundled native daemon: deployment and automatic QR contract

Read-only research against sibling `agent-wechat` commit `bf0400a3b3cde46727e38952752642f718d7ea63`; upstream paths/line numbers below are relative to that repository. No upstream edits, builds, credentials, browser, daemon launch, login or send were performed. This is a proposed integration contract, **not evidence that the combined image or a real account works**. Coordinator owns packaging/supervision; backend owns provisioning/lifecycle; frontend consumes the authenticated manager QR/status APIs only.

Reference abbreviation: **R** = `packages/native-client-rust/crates/`, e.g. `R/wechat-api/src/lib.rs`.

## Critical conclusions

- **Bundling is permitted:** upstream is MIT, not SnowLuma's source-available license; retain its copyright/license and third-party notices (`LICENSE:1–21`; `deploy/native/Dockerfile:42–49`). No official executable, X11, VNC, ptrace or privileged Docker integration is required (`deploy/native/README.md:3,59`).
- **Blank-profile login remains experimental:** supported initial scope is an existing stopped official profile (`packages/native-client-rust/FEATURES.md:5–8`). Fresh native initialization created seven encrypted databases and supported native sync/media in an upstream controlled test, but complete first-time initialization and official-client rendering were not established (`packages/native-client-rust/FEATURES.md:103`). Auto-provision can use this path, but must show the warning and real errors; never promise every account/device works.
- **Some QR approvals require phone-to-daemon LAN access:** native temporarily binds `0.0.0.0` on the first available TCP port **8050–8100**, enumerates/advertises actual non-loopback local IPv4 addresses, and exposes `lanChallenge:'waiting_for_phone'`. There is no public advertised-IP/port override in server TOML. Docker bridge IPs may be unreachable from the phone; publishing only dashboard/OneBot ports does not solve that. Linux host networking or independently verified phone-reachable container networking is needed if this challenge occurs; host networking itself is not proof of approval (`R/wechat-protocol/src/lan_login.rs:77–87,169–176,190–198,219–246`; `R/wechat-platform/src/network.rs:4–20`; `packages/native-client-rust/FEATURES.md:30`).

## 1. Build and package locally

| Item | Exact source-backed requirement |
|---|---|
| Compiler/output | Rust **1.93.1**, package `wx-native`, executable **`wx`**; workspace edition2021, declared Rust minimum1.93.1, version1.3.3 in this snapshot (`rust-toolchain.toml:1–4`; `packages/native-client-rust/Cargo.toml:5–12`; `R/wx/Cargo.toml:1–10`). |
| Shipping build | Upstream uses `rust:1.93.1-bookworm`, cargo-chef0.1.77, `cargo build --release --locked --package wx-native` after copying the native workspace; output `/build/target/release/wx` (`deploy/native/Dockerfile:4–22,27`). Node/pnpm/desktop are not needed for this direct native build. |
| Native build tools | C toolchain is needed: the build compiles vendored portable SILK C via `cc` (`R/wechat-protocol/build.rs:1–22`). SQLCipher/OpenSSL are vendored via workspace dependency features, not a runtime dependency on an installed official client (`packages/native-client-rust/Cargo.toml:21,28`). Use the upstream Bookworm builder rather than guessing a minimal Rust base has every required tool. |
| Runtime ABI | Linux x64/ARM64 GNU targets, **glibc2.36+**; no provided musl artifact. Build on the matching local architecture; `--platform` alone is not architecture validation (`deploy/native/README.md:9,16,35,59`). Bookworm-based Node runtime is compatible with this declared baseline; Alpine/musl is not an interchangeable base. |
| Runtime packages | Upstream explicitly installs `ca-certificates tini ffmpeg` on `debian:bookworm-slim`; FFmpeg package supplies FFprobe. Direct binary operators must supply FFmpeg/FFprobe for audio/video preparation (`deploy/native/Dockerfile:32–35`; `deploy/native/README.md:59`). Keep distro package dependencies and copyright files; actual dynamic-link dependencies of the produced binary still require local `ldd`/runtime smoke verification. |
| Process/data ownership | Upstream uses UID/GID10001, private data/scratch directories0700, HOME at durable root, TMPDIR at private scratch, foreground `wx serve`, SIGTERM and tini (`deploy/native/Dockerfile:36–55`). A combined image may select another shared nonroot UID, but **both manager and wx must legitimately own/read the private token and native data**. Do not loosen token permissions to make different UIDs work. |
| Required notices | Preserve `LICENSE`, `packages/cli/THIRD_PARTY_NOTICES.txt`, `R/wechat-protocol/NOTICE`, `R/wechat-protocol/fixtures/LICENSE-CITIZENLAB`, `R/wechat-protocol/vendor/silk/LICENSE-MIT`, `R/wechat-protocol/vendor/silk/LICENSE-SDK`, `R/wechat-media/NOTICE.md`, `R/wechat-media/LICENSE-CHATLOG`; this is the upstream image's explicit set (`deploy/native/Dockerfile:42–49`). SILK wrapper MIT/Skype BSD-style attribution and no endorsement/patent grant, plus Apache2 WXGF attribution, are stated in `packages/cli/THIRD_PARTY_NOTICES.txt:27–114`. Retain distro/FFmpeg license material and produce the combined image's dependency inventory too; MIT for wx does not replace other packages' licenses. |

Build commands to adapt in an **isolated local build context**, not run as part of this research:

```sh
# Native workspace copied into the builder; no accounts/credentials in context.
cargo +1.93.1 build --release --locked \
  --manifest-path packages/native-client-rust/Cargo.toml --package wx-native
# Binary: packages/native-client-rust/target/release/wx
# Upstream Docker builder alternative: unique, nonshared tag, local Unix Docker only.
DOCKER_HOST=unix:///var/run/docker.sock docker build \
  --target builder -f deploy/native/Dockerfile \
  -t agent-wechat-native:bundled-research-UNIQUE .
```

`UNIQUE` is an operator-chosen build identifier, not a shared `:local`/`:latest` tag. Coordinator is already building; **do not start another build**. Upstream release helper also builds locally, refuses existing artifacts, creates a unique builder tag and executes a temporary smoke test; it needs Node/git/Docker/Python and writes artifact output, so a minimal image build should use the native Docker stage directly (`scripts/native-build-release.sh:2–7,23–30,41–60`). No source build command above was executed here.

## 2. Private daemon configuration, tokens and durable layout

Use fixed internal native settings, not backend-address/token/account controls in the browser. Suggested generated server file:

```toml
schemaVersion = 1
listen = "127.0.0.1:6174"
dataDir = "/data/native"
# Deliberately omit tokenFile: wx creates /data/native/api-token once.
```

Start the foreground child with `/usr/local/bin/wx serve --server-config /data/native-server.toml`. The explicit config must exist; omitted default config may be absent. File schema is camelCase with unknown fields rejected; present files require `schemaVersion=1` and are limited to64KiB. File-relative paths resolve beside TOML; CLI/env paths resolve against CWD. Precedence is CLI server config > `AGENT_WECHAT_SERVER_CONFIG` > XDG/HOME default; data directory CLI > `AGENT_WECHAT_DATA_DIR` > TOML > XDG/HOME (`R/wechat-config/src/lib.rs:60–72,102–164`). Use absolute paths to avoid surprises.

| Rule | Source / integration consequence |
|---|---|
| Loopback API | Default/listen must be loopback. Remote listener requires all of `networkListen,tlsCertFile,tlsKeyFile`, with a distinct nonzero port (`R/wechat-config/src/lib.rs:175–202`). Bundled manager needs **no networkListen**; never publish native6174 or proxy its whole API to browsers. |
| Automatic owner token | Without an explicit tokenFile, default is `<dataDir>/api-token`; `wx serve` calls `provision_token(path,true)`. It uses32 random bytes →64 lowercase hex, creates0600 with create-new, fsyncs, and reuses rather than rotates an existing file (`R/wechat-config/src/lib.rs:159–164`; `R/wx/src/main.rs:1861–1865`; `R/wechat-api/src/lib.rs:1254–1280`). Manager reads it privately after readiness, never prints/returns it. |
| Explicit tokenFile | Missing explicit file is fatal, not auto-created. Existing token must be a nonsymlink owner-only regular file<=1024 bytes; trimmed value>=32 ASCII graphic bytes, max effectively1024. A newline counts toward file-size bound. Linux ownership must equal effective UID and no group/other bits are allowed (`R/wechat-api/src/lib.rs:1231–1259`; `R/wechat-platform/src/lib.rs:110–125`). Safe generated64-hex plus newline fits both native and gateway validation. |
| Alternative stdin token | `serve --token-stdin` exists but conflicts with configured tokenFile and expects a bounded private stdin read. It is not necessary for persistent bundled file-based setup (`R/wx/src/main.rs:1840–1865`). Never place a token in argv/URL/frontend state. |
| Authorization | API uses case-sensitive `Authorization: Bearer TOKEN`, SHA256 constant-time owner digest or scoped token digest. Only GET `/health` bypasses auth. Owner has unrestricted claims; scoped account creation requires admin plus wildcard account scope; login/QR require login scope (`R/wechat-api/src/lib.rs:86–108,407–443,537–554,606–625,667–688`). One internal owner token can provision; dashboard sessions remain a separate security boundary. |
| Storage keys | Default vault key is `<dataDir>/storage-key`, generated only when no protected state exists; pagination uses `<dataDir>/cursor-key`, generated only when no retained views exist (`R/wechat-core/src/runtime.rs:278–302`). Keep both with the registry/accounts; missing keys must fail, not reset the data root. `storageKeyFile` and16-byte `profileFormatKeyFile` are optional TOML overrides, not required setup inputs. |
| Fresh-profile format | Core already loads the supported build's bundled MMKV format key (`R/wechat-core/src/runtime.rs:326`); never prompt the user for it or copy its bytes into app settings. Optional override is compatibility-only; accepted account credentials, managed storage and a32-byte database password still gate bootstrap (`R/wechat-core/src/bootstrap.rs:64–125`). |
| Durable/scratch split | Persist entire `/data/native` registry, accounts/profile/agent sidecars, keys and token, separately from the gateway SQLite/admin state. Managed profiles live `accounts/<id>/profile/`, sidecars `accounts/<id>/agent/`. Keep private disk-backed TMPDIR separate; upstream readers bound each DB2GiB/snapshot8GiB, potentially one full snapshot per active account; no automatic volume quota is implied (`deploy/native/README.md:104–124`). Never clean native root as disposable cache. |

Supervise one foreground wx child, not `wx daemon start` plus another process manager. Bound readiness; verify authenticated `/v1/status` product/native/apiVersion/serverId plus owned child PID/dataDir/ownershipGeneration, not merely unauthenticated `/health` or "port open" (`R/wechat-api/src/lib.rs:485–520`; `R/wx/src/main.rs:1870–1888`). Treat unexpected occupied6174 as conflict, never attach to an arbitrary process. Forward SIGTERM to both manager/gateway and native child and await exit; wx handles SIGTERM/ctrl-C and graceful HTTP shutdown (`R/wx/src/main.rs:843–859,1886–1910`). Tini alone forwarding to a supervisor does not implement that supervisor's child shutdown policy.

## 3. Auto-provision exactly one managed account

**No backend form is needed**, but backend still needs private persisted ownership/account/login records. Auto-provision is a manager mutation workflow, never a side effect of status/QR GET requests.

1. Open/reuse fixed private native dataRoot and expected backend identity; wait for authenticated daemon readiness. Load the manager-owned canonical account ID (e.g. `wechat-default`) and compare against recorded serverId. Never select the first returned account or replace a gateway binding silently.
2. GET `/v1/accounts/{id}` / list to reconcile. Only if no selected registration exists and no ambiguous prior create intent exists, persist an account-create intent with this exact ID **before** one POST `/v1/accounts`:

   ```json
   {"id":"wechat-default"}
   ```

   Optional `alias` is allowed but unnecessary; **no profile/device/password/createFresh fields exist**. API rejects unknown fields, otherwise generates a random `account-<u64>` when id is omitted—unsuitable for lost-response reconciliation (`R/wechat-api/src/lib.rs:537–564`). Canonical id/alias must be1..64 ASCII alnum/underscore/hyphen; alias is globally collision-checked (`R/wechat-store/src/lib.rs:265–274,352–377`).
3. Creation201 returns registration `{id,storageMode:"managed",profilePath,schemaCompatibility:"unverified"}`, not online status. It creates an empty managed profile and agent control store with an empty copy manifest; it does **not** create an authenticated identity/device or complete official databases (`R/wechat-store/src/operations.rs:160–181`; `R/wechat-store/src/lib.rs:374–419`). Read status next. Never expose raw profile paths unauthenticated.
4. Lost create response: GET **the same ID**; do not submit another generated ID or overwrite a directory. Existing/unregistered directories are preserved and refused; a crash after profile publish but before registry commit requires attention (`R/wechat-store/src/lib.rs:341–346,411–414`). No create idempotency header contract exists.
5. If authenticated+online, start/reuse gateway bound to this exact server/account/profile/DB identity. If reconnecting, show restoration progress and allow native workers time; if disconnected/needs login, initiate one fenced login intent as below. Any identity/database mismatch blocks—no fresh DB/reset workaround.

The first QR path generates and seals a Linux protocol device only when absent (`UnifiedPCLinux x86_64` protocol identity, independent of host CPU); later logins reuse it and validate profile/device identity (`R/wechat-core/src/runtime.rs:959–984`; `deploy/native/README.md:16`). Do not manufacture device IDs or change architecture strings in integration.

## 4. Automatic login and authenticated QR projection

Recommended fixed initial **auto-login** request (manager's180s policy, not native defaults):

```http
POST /v1/accounts/wechat-default/login-attempts
Authorization: Bearer <private-owner-token>
Idempotency-Key: <persisted-opaque-intent-key>
Content-Type: application/json

{"strategy":"auto","allowQr":true,"forceQr":false,"timeoutSeconds":180,"computerName":"WeChat Gateway","qrRefresh":{"mode":"auto","maxRefreshes":3}}
```

Native aliases and behavior:

| Operation / default | Exact contract |
|---|---|
| Begin/poll/cancel/image | POST `/login-attempts`; GET or DELETE `/login-attempts/{operationId}`; GET `/login-attempts/{operationId}/qr?generation=N`; optional POST `/{operationId}/cancel`. These reuse legacy `/auth/login` and `/operations` handlers (`R/wechat-api/src/actions.rs:17–23`; `R/wechat-api/src/lib.rs:606–694`). No native refresh-now route or list-all/login-key lookup GET exists in the route registry. |
| Request defaults | Native strategy auto, allowQr true, forceQr false, timeout300s, computerName `agent-wechat`, refresh auto/max3. Native bounds timeout10..900, computerName nonempty<=100 UTF-8 bytes, refresh0..3; QR strategy with allowQr false invalid (`R/wechat-core/src/runtime.rs:123–194,734–745`). Manager's existing180s/range30..900 remains a stricter UI policy, not native default. |
| Strategies | `auto`: try active heartbeat/renewal then saved-device trust; only fall back to QR when allowed. `saved-device`: no QR, reports needs_login if unusable trust. `qr` or forceQr:true deliberately bypasses saved trust, so **do not force fresh QR on every process start** (`R/wechat-core/src/runtime.rs:850–1005`). “Only QR login UI” should mean no backend configuration screen, not destruction of working saved login. |
| Durable intent | Save exact body/key/authority before POST; persist returned operation id202. Same key+normalized hash returns the old operation, not a new submission; account mutation gate prevents parallel login (`R/wechat-core/src/runtime.rs:747–816`; `R/wechat-api/src/lib.rs:613–624`). A status GET/browser reload must not invent a new key. Unknown POST acceptance remains explicit; operator continuation can replay only the original request/key under unchanged identity. |
| Challenge state | starting → resuming OR awaiting_scan/awaiting_approval → authenticating → succeeded; terminal needs_login/expired/rejected/cancelled/failed. Result during challenge includes qrGeneration, expiresAt (Unix seconds, QR creation time+240s), qrAvailable and lanChallenge (`R/wechat-core/src/runtime.rs:950–955,1007–1025,1082–1136`; `R/wechat-protocol/src/client.rs:599–609`; `R/wechat-core/src/upstream.rs:351–352`). The180s manager deadline can expire before the initial240s image lifetime; overall timeout wins, not the image countdown. Unknown states are not success. |
| QR bytes | PNG, no-store, requires login auth; generation mismatch409 `login_challenge_superseded`; only awaiting_scan/awaiting_approval are eligible, otherwise unavailable. PNG is normalized to a white image and encrypted at rest (`R/wechat-api/src/lib.rs:667–693`; `R/wechat-core/src/runtime.rs:1019–1025,709–719`). Manager must bound/verify PNG, reread operation for generation races, and proxy with admin session—not embed owner bearer in an image URL. |
| Refresh | Auto refresh only on expiry **before scanned**, up to3 refreshes (generation1..4), under overall timeout. Poll temporary transport errors retry the **same** challenge within expiry/deadline, not a new login mutation (`R/wechat-core/src/runtime.rs:1029–1065,1115–1136`). Manual replacement is cancel-old/observe/recheck/new-intent, never while approval/authentication is uncertain. |
| Approval/initialization | After approval native completes authentication once, checks logout/profile/account identity, commits credentials and initializes managed profile, then records succeeded and starts workers (`R/wechat-core/src/runtime.rs:558–583,1082–1113`). Init may report pending if password/format key missing, or throw identity/schema/storage errors; profile-initialization result explicitly says officialStartupVerified:false (`R/wechat-core/src/bootstrap.rs:75–102,129–196`). Read fresh account authenticated+connection online and verify profile readiness; neither accepted POST nor displayed QR proves success. |
| Cancellation | DELETE sets cancellation; cancelled authenticating reports authenticationMayBeActive, and late accepted-but-not-installed can be reported separately. Read account after cancellation; cancellation is not guaranteed remote revocation (`R/wechat-core/src/runtime.rs:680–707,1085–1092`). |

**LAN warning must remain actionable:** `waiting_for_phone` is a risk-extension challenge, not phone approval. Its listener sends an attempt-scoped bounded token and does not grant local authorization; lost LAN upload never automatically creates another nonce/token exchange (`R/wechat-protocol/src/lan_login.rs:1–2,153–176`; `R/wechat-protocol/src/client.rs:1452–1474`). Keep outbound internet/DNS connectivity and same-LAN phone reachability distinct from daemon API readiness; `--network none` is appropriate only for synthetic smoke, never a promise of real QR login.

## 5. Restart / offline restoration and failure policy

- Native startup opens protected stores/vaults, recovers uncertain sends/media/logout/saved-profile receipts and marks interrupted active login/sync/metadata operations **failed, `operation_interrupted`**, retaining staged data; it does not resume an old QR network task or replay its RPC (`R/wechat-core/src/runtime.rs:343–357`; `R/wechat-store/src/operations.rs:423–440`). Remove old QR immediately; require intentional new intent after reconciliation, not an endless auto-login loop.
- `start_workers()` expressly never opens QR. It starts account push/workers and ticks only desired=connected accounts; auto-connect disabled prevents new-owner restoration until validated. Loop retries connection failures with bounded5..60s backoff; active polling uses5..30s intervals. Successful heartbeat saves current-process validated generation (`R/wechat-core/src/runtime.rs:1912–1984,2034–2074`).
- Account status distinguishes authenticated only after ownership-generation validation. Saved auth+desired connected can be `reconnecting`; a registered account or sealed credential file alone is not online (`R/wechat-core/src/runtime.rs:619–644`). During offline startup surface native unreachable/reconnecting/error and retain all account/gateway storage; do not wipe/recreate an account or silently force QR to “fix” network failure.
- Restored connected workers also drain the native queued-send list (`R/wechat-core/src/runtime.rs:2014,2073–2084`): startup is not globally read-only against an existing account. Synthetic packaging tests must use a new isolated volume, never a production data mount; integration must not manipulate queue state or replay uncertain sends to force recovery.
- Native authentication rejection commits local logout inhibition; transient transport errors do not authorize new login or uncertain mutation retry (`R/wechat-core/src/session_auth.rs:64–119`). Explicit disconnect retains trust but sets desired disconnected; local logout establishes a fence. Automatic setup must not override an operator's disconnect/logout by reopening QR on every poll (`R/wechat-core/src/runtime.rs:647–678`; `R/wechat-store/src/authorization.rs:223–245`).
- Persist native data, supervisor binding, selected account and login intent separately but coherently across container replacement. Missing key, account/device mismatch, incompatible/partial profile, occupied native port or storage-full is a visible blocked state, not permission to replace history. Full backups include native keys/profile/sidecars and gateway DB; code/image upgrade must not mutate that ownership policy.

## Delivery checks for the other owners

- [ ] Coordinator: same-image wx + Node, matching local architecture, pinned native source/lockfile, runtime linker/package smoke, all above notices, no shared image tags or upstream modifications.
- [ ] Supervisor: nonroot/private durable native+scratch roots, one writer, fixed internal loopback TOML, generated/reused owner token, bounded authenticated readiness and child identity check, bounded child+gateway shutdown, explicit crash/error state.
- [ ] Backend: no backend config inputs; stable-ID create reconciliation; persisted/fenced one-shot auto intent; read-only status/image GET; saved-session restore first; unknown/cancel/restart fencing; correct QR generation/time/PNG handling; blocked identity/storage errors; no mutation/send retries.
- [ ] UI: automatic initial QR journey, generation-fenced image + scan/approval/LAN status, retry/cancel only when safe, experimental-profile warning, online only from fresh account status, no native token/path leaks or fake successful login.
- [ ] Verification: fresh-volume synthetic provisioning, restart with preserved token/keys/account, occupied6174/wrong-owner/private-file errors, no unintended create/login on polls, interrupted/unknown attempts, PNG race/expiry, offline restore, shutdown, local isolated combined-image smoke; real phone approval and live messaging remain separate user-authorized gates.

Only this document was written by this worker; **no combined-image build or live-account compatibility claim is made**.
