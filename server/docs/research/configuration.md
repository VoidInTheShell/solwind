# Configuration behavior research: SnowLuma and the independent WeChat gateway

## Scope, provenance, and interpretation

This is an independently written behavior inventory, **not copied implementation, an implementation plan derived from source, or permission to reuse SnowLuma**. SnowLuma identifies its license as source-available, not OSI open source, and restricts commercial use, derivative releases, and developing another project based on it (`../../../SnowLuma/LICENSE:L12–16,L54–76`). Obtain appropriate permission/legal review before any source-based reuse; do not copy its code, UI, assets, native components, or configuration implementation. Product recommendations below concern independently specified gateway requirements and ordinary OneBot/administration concepts, not a port of SnowLuma.

Research inputs: checked-in source only; SnowLuma revision `e9faec0e28298c6837ecd41d6132900c7bf08343`; gateway working-directory source (not a Git repository at inspection). Read both target `AGENTS.md` files. Discovery began with English Fast Context semantic searches, followed by exact FastCtx file/search inspection. No credentials, actual configuration files, databases, user accounts, browser, live services, installs, builds, sends, or SnowLuma modifications were used. All claims are **static-source observations**, not live validation. The gateway may change during parallel work; the baseline cited here is its `src/config.js` with `loadConfig` at lines 21–47 and `src/transports.js` with constants at lines 5–7.

Terminology:

- **Compatible**: the concept is meaningful for WeChat; this does **not** mean the current gateway implements it.
- **QQ-only**: the exact feature depends on QQ protocol/client behavior and should not appear as a functional WeChat control.
- **Not implemented**: absent from the inspected gateway configuration/runtime surface; a disabled or informational item is acceptable, an apparently working switch is not.
- **Saved**: durable desired configuration; **effective**: actual running policy/resource, which can differ because of environment overrides, lifecycle boundaries, or failed application.
- `N = 2,147,483,647` milliseconds (Node timer ceiling). MiB means 1,048,576 bytes. MB-labelled SnowLuma log settings multiply by 1,048,576.

## Source reference key

Each table cites an alias plus inclusive source lines, e.g. `C:L824–848`; the alias resolves to the exact path below. SnowLuma paths are relative to `../../../SnowLuma/`; gateway paths are relative to `../../`. Line references describe this snapshot and can drift after edits.

| Alias | Exact source path |
| --- | --- |
| C | `../../../SnowLuma/packages/onebot/src/config.ts` |
| T | `../../../SnowLuma/packages/onebot/src/types.ts` |
| G | `../../../SnowLuma/packages/onebot/src/global-config.ts` |
| R | `../../../SnowLuma/packages/common/src/runtime.ts` |
| A | `../../../SnowLuma/packages/onebot/src/network/adapter.ts` |
| NM | `../../../SnowLuma/packages/onebot/src/network/network-manager.ts` |
| H | `../../../SnowLuma/packages/onebot/src/network/http-server-adapter.ts` |
| P | `../../../SnowLuma/packages/onebot/src/network/http-post-adapter.ts` |
| WC | `../../../SnowLuma/packages/onebot/src/network/ws-client-adapter.ts` |
| WS | `../../../SnowLuma/packages/onebot/src/network/ws-server-adapter.ts` |
| FC | `../../../SnowLuma/packages/onebot/src/network/ws-server-connections.ts` |
| U | `../../../SnowLuma/packages/onebot/src/network/utils.ts` |
| F | `../../../SnowLuma/packages/onebot/src/event-filter.ts` |
| I | `../../../SnowLuma/packages/onebot/src/instance.ts` |
| M | `../../../SnowLuma/packages/onebot/src/manager.ts` |
| S | `../../../SnowLuma/packages/core/src/webui/server.ts` |
| SY | `../../../SnowLuma/packages/core/src/webui/system-settings.ts` |
| EX | `../../../SnowLuma/packages/core/src/webui/listener-exposure.ts` |
| TLS | `../../../SnowLuma/packages/core/src/webui/tls.ts` |
| IP | `../../../SnowLuma/packages/core/src/webui/client-ip.ts` |
| TP | `../../../SnowLuma/packages/core/src/webui/onebot-token-policy.ts` |
| LS | `../../../SnowLuma/packages/core/src/webui/storage-settings.ts` |
| LR | `../../../SnowLuma/packages/core/src/webui/storage-routes.ts` |
| SM | `../../../SnowLuma/packages/core/src/webui/storage-management.ts` |
| LF | `../../../SnowLuma/packages/common/src/log-file-transport.ts` |
| L | `../../../SnowLuma/packages/common/src/logger.ts` |
| UI | `../../../SnowLuma/packages/core/src/webui/ui-config.ts` |
| CO | `../../../SnowLuma/packages/common/src/coerce.ts` |
| NC | `../../../SnowLuma/packages/core/src/notifications/config.ts` |
| AU | `../../../SnowLuma/packages/core/src/webui/auth.ts` |
| OTP | `../../../SnowLuma/packages/core/src/webui/totp.ts` |
| UP | `../../../SnowLuma/packages/common/src/update-source.ts` |
| US | `../../../SnowLuma/packages/core/src/update/sources.ts` |
| UR | `../../../SnowLuma/packages/core/src/webui/update-routes.ts` |
| WT | `../../../SnowLuma/packages/common/src/webui-target.ts` |
| HS | `../../../SnowLuma/packages/onebot/src/history-sync.ts` |
| ST | `../../../SnowLuma/packages/onebot/src/stream-storage.ts` |
| MS | `../../../SnowLuma/packages/onebot/src/message-store.ts` |
| CORE | `../../../SnowLuma/packages/core/src/index.ts` |
| ENV | `../../../SnowLuma/packages/common/src/env.ts` |
| VC | `../../../SnowLuma/packages/protocol/src/highway/upload-settings.ts` |
| EXT | `../../../SnowLuma/packages/onebot/src/actions/extended.ts` |
| GC | `../../src/config.js` |
| GG | `../../src/gateway.js` |
| GT | `../../src/transports.js` |
| GN | `../../src/native.js` |
| GS | `../../src/store.js` |
| GI | `../../src/index.js` |

## 1. Configuration stores and saved-versus-effective behavior

| Store / boundary | SnowLuma behavior | WeChat interpretation and current gap | Evidence |
| --- | --- | --- | --- |
| Fresh OneBot configuration | Only when neither global nor account file exists: HTTP `127.0.0.1:3000`, WS `127.0.0.1:3001`, root paths, independent random 32-byte base64url tokens; array messages; no self reports; HTTP WS/SSE off; no outbound clients. An intentionally empty existing topology does not recreate factory listeners. | Compatible safe-default concept. Current gateway instead has one shared HTTP/WS listener on loopback port 5700 and requires supplied secrets; do not silently create additional listeners. | C:L25–87,L103–132,L1192–1212; GC:L24–45 |
| Global OneBot inheritance | `config/onebot.json` is an inheritance source. Legacy account overlays collect adapters by name: later same-name entry replaces the whole parsed entry, retaining first insertion order; this is not a field-by-field object merge. Legacy nested/top-level lists and `httpPostEndpoints` are accepted. | Compatible migration concept, not implemented. An independent WeChat schema should prefer explicit versioned complete desired state over QQ file-name conventions. | C:L103–128,L1157–1190,L1332–1408 |
| Account snapshot | `config/onebot_<uin>.json` with `mode: snapshot` ignores global inheritance; user saves write complete snapshots. Automatic legacy/default materialization may write `overlay`. Removing an inherited node becomes durable only after snapshot save. | Compatible; replace numeric UIN scope with validated opaque native account identity. Current gateway is single-account/environment-only. | C:L106–128,L213–228,L1059–1080; GC:L21–46 |
| Load versus write validation | Compatibility loading coerces strings/numbers, fills defaults, can omit unusable legacy adapters; normalized public writes use strict shape checks. Restore has a separate stricter allowed-key validator and counts adapters so duplicates/unusable entries cannot disappear silently. Public `assertValidOneBotConfig` is not a blanket unknown-key rejection. | Compatible; use one documented canonical API schema, reject unsupported settings rather than claiming they work. Show normalization warnings for imports. | C:L291–542,L665–789,L1332–1384,L1415–1507,L1557–1583 |
| Corruption | Corrupt account desired-state file aborts load; corrupt global inheritance file logs and is ignored. No fallback that silently revives old/default account endpoints. | Compatible fail-closed account identity/transport policy. Current gateway validates startup env and stops on failure; it has no saved settings loader. | C:L107–110,L1585–1608; GI:L22–35 |
| OneBot save then apply | Validate → token policy → atomic account save → await exact submitted snapshot reconcile. Response separately reports `saved`, `applied`, `online`, per-adapter errors/status; offline means saved for next session, not active now. Apply crash can return `success: true, saved: true, applied: false`. | Essential compatible behavior. Current gateway has no settings endpoint, persistent desired-state store, hot reload, or per-adapter reconciliation API. Never label an env-file edit “applied”. | S:L1941–2065; C:L1611–1643; GI:L22–27 |
| Reconciliation | Serialized desired plans, globally unique adapter names per account; adapter close/reopen based on binding identity; best-effort old-node restoration on failures remains visibly degraded, not healthy/applied. | Compatible. Gateway startup/close exists but no such reload surface. Report binding health, not merely successful JSON persistence. | NM:L21–65; A:L87–114,L158–222 |
| OneBot environment overrides | `SNOWLUMA_ONEBOT_HTTP_PORT` / `SNOWLUMA_ONEBOT_WS_PORT` affect only factory-named listeners in memory, never saved. Invalid/conflicting overrides are ignored with warnings. GET loads through this path; a POST applies exact submitted value, not a subsequent env-merged reread. | Compatible distinction; avoid presenting the GET result as an unqualified disk snapshot. Independent admin should show saved/effective/origin separately. | C:L130–210; S:L1948–1952,L2022–2026 |
| Global protocol store | `config/snowluma.json`; known-section partial merge, normalizes supported sections, writes/renames, then reloads all running instances. Unknown sections are not preserved by normalization/serialization. | Exact current knobs are QQ-specific; compatible section-merge concept only. No WeChat global-protocol settings endpoint exists. | G:L68–97,L121–159; S:L2147–2182 |
| Runtime store | `config/runtime.json`: backfill/normalize disk first; apply environment patch only in memory. `readRuntimeConfig` is no-env/read-only; `updateRuntimeConfig` merges onto disk, not env-effective state. | Essential compatible saved/effective/source model. Current gateway reads env once at process startup. | R:L141–176; GI:L22–25 |
| System listener edits | Settings GET exposes saved values, overridden field names, actual `listeningPort`, and restart-required. Saving does not rebind the active WebUI listener; cert upload also needs restart. | Compatible, not implemented. Changing gateway bind, token, backend URL, account or database should initially require controlled restart. | S:L1380–1442,L1514; SY:L16–79 |
| Log storage edits | Separate serialized transaction: reject env-locked fields, apply/verify runtime policy first, persist/verify second, roll back on failure; returns saved and observed effective values. Rollback failures stay explicit. | Compatible, not implemented. Do not reuse OneBot's weaker “saved but degraded” interpretation without documenting operation-specific behavior. | LS:L21–30,L81–170,L238–249; LR:L89–160 |
| UI preferences | `config/ui.json`, cached server-side. Merge at appearance/layout/pages section level, not each nested field; supplied section is normalized with defaults. Missing section preserves previous value. Server image metadata is not client-writeable. Browser cache is first-paint optimization, not canonical config. | Compatible but not implemented. Cosmetic preferences must never modify transport/account policy. | UI:L6–21,L780–857 |

### Binding and live-policy changes that must not be conflated

- HTTP host/port/path/embedded-WS/frame limit (when WS enabled) change its binding; event formatting/self-report policy and SSE settings update derived connection policy. Embedded WS token rotation disconnects old authorized peers; SSE token/report changes revoke streams and invalidate replay (`H:L228–240`; `FC:L93–107`; `../../../SnowLuma/packages/onebot/HTTP_SSE.md:L65–84`).
- Standalone WS binding identity includes host/port/path/role/token/frame cap; reverse WS includes URL/role/reconnect/token/frame cap (`WS:L156–164`; `WC:L116–129`). HTTP POST snapshots URL/token/timeout for each in-flight event, so one event cannot mix credential and target epochs (`P:L55–82`).
- `historySync.enabled` is captured at instance construction; editing it does **not** backfill immediately even if network reload reports applied (`I:L138–147,L215–227`; `T:L134–138`).
- Global rkey/music-sign values update running instance context; video concurrency is deployment-wide and newly started video uploads snapshot it (`I:L273–278`; `M:L269–276`; `VC:L1–18`).

## 2. Exhaustive OneBot transport field matrix

`B` below applies to **each entry** of all four lists: `networks.httpServers[]`, `httpClients[]`, `wsServers[]`, `wsClients[]`. Fresh-install defaults differ from defaults when parsing a manually defined entry; notably the parser's omitted listener host is **0.0.0.0**, not loopback. Use explicit bind addresses.

### Shared fields and topology

| Field | Default / validation / runtime meaning in SnowLuma | WeChat mapping and gateway status | Evidence |
| --- | --- | --- | --- |
| `networks.httpServers` | Required canonical array; incoming HTTP actions; optionally WS and/or SSE on same listener. Empty allowed. | Compatible; current shared listener HTTP+WS always starts, no list/toggle. | T:L62–95; C:L673–707; GT:L199–313 |
| `networks.httpClients` | Required array, default empty; outgoing event HTTP POST, not an HTTP action client and not an SSE native backend. | Compatible, **not implemented**; do not confuse native HTTP requests with OneBot event posting. | T:L72–75,L90–95; P:L67–114; GG:L12–14 |
| `networks.wsServers` | Required array; incoming forward-WS clients. Factory default root universal listener. | Compatible; current embedded WS has `/`, `/api`, `/event` only, no separate listener list. | T:L77–82; C:L66–78; GT:L293–313 |
| `networks.wsClients` | Required array, default empty; implementation connects outward to reverse-WS consumer. | Compatible; current gateway supports one optional reverse URL, universal role only. | T:L84–95; WC:L149–175; GC:L28–34; GT:L323–350 |
| `B.name` | Nonempty trimmed string; unique across all four kinds per account. Legacy parser auto-names missing entries. Name is management identity, not endpoint auth. | Compatible, **not implemented** as named adapters. Must use stable IDs if topology editing is added. | C:L791–831,L1359–1407 |
| `B.enabled` | Omitted = active; boolean if present. Disabled entries remain configured. Clients require URL when active; disabled entries can retain empty URL. Enabled listeners conflict on exact/wildcard host+port regardless of path. | Compatible, **not implemented** as per-adapter switch; missing reverse URL is the only current transport opt-out. | T:L30–38; C:L929–998; A:L175–179 |
| `B.accessToken` | Optional string; empty means no inbound auth / no POST signature / no outbound bearer. Fresh factory listeners get random 32-byte tokens. API token-change policy is stricter than this shape check; see auth table. | Compatible; current env loader requires inbound token ≥16 characters, separate optional reverse token, no no-auth admin switch. | C:L60–87,L837–839; U:L12–38; GC:L10–19,L24–25,L44 |
| `B.messageFormat` | `array` or `string`; default array (or legacy inherited top-level value). String output substitutes `raw_message` for array `message` on message/message_sent events, not arbitrary events or action result rewriting. | Compatible; gateway currently emits array text segments plus escaped raw_message only; no format control. | C:L1173–1175,L1415–1424; F:L23–66; GG:L65–73 |
| `B.reportSelfMessage` | Default false (or legacy inherited bool); true permits `post_type=message_sent`; false suppresses that event class only. It is not an allow/deny user filter. | Compatible concept, **not implemented**; current intake emits only incoming live committed messages. A switch alone cannot create outgoing native events. | F:L23–66; GG:L55–76 |
| Legacy top-level `messageFormat`, `reportSelfMessage`, `httpServers`, `httpClients`, `httpPostEndpoints`, `wsServers`, `wsClients` | Compatibility import/inheritance inputs, not extra canonical knobs; nested lists ingested before legacy alias/top-level lists. User save canonicalizes. | Not implemented and unnecessary for a new independent gateway schema. Do not import SnowLuma files as a product feature. | C:L291–305,L1157–1190,L1373–1384,L1510–1518 |
| `mode` | Persisted account marker `snapshot` or legacy `overlay`; not a transport runtime toggle. | Compatible version/migration concern; no current counterpart. | C:L213–228,L319–320,L1059–1079 |

### HTTP server, POST client, and WS-specific fields

| Scope / field | Default / validation / behavior in SnowLuma | WeChat mapping and gateway status | Evidence |
| --- | --- | --- | --- |
| HTTP server / `host` | Parsed omission `0.0.0.0`; factory `127.0.0.1`. Optional string must be trimmed, nonempty, valid IPv4/IPv6 or DNS bind host (≤253, no URL punctuation/whitespace). | Compatible; current host allowlist only `127.0.0.1`, `::1`, `0.0.0.0`. Keep secure default, do not widen it silently. | C:L55,L877–902,L1445–1452,L1650–1664; GC:L26–27 |
| HTTP server / `port` | Required integer 1..65535; bad/missing legacy nonpositive entries may be skipped. Cross-list active bind collision rejection. | Compatible; current gateway 0..65535 (0 permits ephemeral local/test binding), default 5700; same listener for HTTP and WS. | C:L877–884,L929–972,L1439–1453; GC:L43 |
| HTTP server / `path` | `/`; empty normalized to root; must be normalized URL pathname beginning `/`, no query/hash/surrounding whitespace. Terminal slash normalized by adapter. Actions live under configured prefix. | Compatible, **not implemented** configurable prefix; gateway fixed root HTTP envelope or single action path. | C:L904–925; U:L182–190; H:L394–409; GT:L232–275 |
| HTTP server / `enableWebSocket` | false; strict optional boolean; enables universal shared listener WS with request-path role classification when role is absent. | Compatible; gateway embedded WS is always enabled, no toggle. | C:L683–685,L1450; H:L266–275; FC:L341–386; GT:L293–313 |
| HTTP server / `enableSse` | false; strict optional boolean; authenticated GET `<path>/_events`, independent of embedded WS enablement. | Compatible, **not implemented** downstream SSE. Native backend SSE is a different direction and cannot stand in for this. | C:L687–689,L1451; H:L416–440; GG:L106–109 |
| HTTP server / `maxPayloadBytes` | Optional inbound **WS** cap, not HTTP body cap. 1,024..2,147,483,648 safe integer; omission = transport default 100 MiB. Only effective when embedded WS enabled. Oversize WS closes 1009. HTTP body cap independently fixed 64 MiB. | Compatible; gateway HTTP and WS both fixed 256 KiB. No current editable cap. Label protocol, direction, and units if exposed. | T:L41–59; C:L851–867; H:L228–235,L688–705; GT:L5–7,L258–268,L293–295 |
| HTTP POST / `url` | Required string; active adapter must be absolute `http:` or `https:` URL; empty allowed only disabled. No native backend or OneBot action endpoint implied. | Compatible, **not implemented**. Future outbound targets need independent destination/credential/redirect and SSRF policy. | C:L975–998,L1456–1470 |
| HTTP POST / `timeoutMs` | Optional; effective default 5,000 ms; positive safe integer ≤N on normalized save. Legacy parser omits nonpositive value. | Compatible, **not implemented**. Current native request/send timeout fields are not POST-report timeout fields. | C:L698–705,L1465–1469; P:L13,L104–114 |
| HTTP POST / signing | `accessToken` used as HMAC-SHA1 secret over exact serialized JSON; `X-Signature: sha1=…`, `X-Self-ID`, JSON content type, User-Agent. Not `Authorization: Bearer`. | Compatible OneBot mechanism, **not implemented**. Secret should be separately scoped, write-only in admin. | P:L94–114,L191–194 |
| HTTP POST / response, retry, quick operations | Marks last successful/rejected/transport-failed delivery. JSON response can execute quick operations. No configurable retry, retry count, backoff, durable delivery queue or maxPayloadBytes; `maxPayloadBytes` explicitly rejected. | Compatible reporting; quick-operation side effects require independent capability/idempotency design. Current durable WS outbox does not implement POST or quick operations. Do not expose a retry switch. | P:L115–187; C:L870–874; GG:L36–44 |
| WS server / `host`, `port`, `path` | Same validation and parser defaults as HTTP listener; factory port 3001; standalone actual server uses configured host/port and validates upgrade paths/auth. | Compatible; current gateway shares host/port with HTTP and fixed paths, not independent WS bindings. | C:L877–972,L1473–1488; WS:L174–205 |
| WS server / `role` | Default `Universal`; normalized save allows only `Api`, `Event`, `Universal`; legacy loader case-normalizes/falls back. At root universal, `/api` and `/event` select their role; nonroot/fixed-role listener accepts its configured base only. | Compatible; current paths implement those modes, but role is not configurable per listener. | C:L1001–1004,L1486,L1539–1554; FC:L341–386; GT:L153–179,L303–310 |
| WS server / `maxPayloadBytes` | Same WS cap range/default as above; changing it requires rebind. | Compatible; fixed 256 KiB currently. | C:L708–712,L851–867; WS:L156–159; GT:L294 |
| Reverse WS / `url` | String; active absolute `ws:` or `wss:` URL; no native certificate/private-key setting here. | Compatible; current gateway additionally rejects URL credentials/query/fragment and requires wss except loopback. Preserve stronger gateway security. | C:L714–716,L975–998; GC:L28–34 |
| Reverse WS / `role` | `Universal` by default; `Api` handles actions only, `Event` sends events only, Universal both; sent as `X-Client-Role`. | Compatible; **not implemented** selectable role, currently Universal. | WC:L131–170,L319–336,L374–381; GT:L329,L349 |
| Reverse WS / `reconnectIntervalMs` | Default 5,000 ms; normalized save integer 1,000..N; legacy load clamps upward to 1,000. Fixed interval reconnect after close; no exposed jitter/exponential backoff/max retries setting. | Compatible; current reconnect 1,000 ms hard-coded by env loader, transport clamps supplied internal value 10..30,000; no env/admin control. | C:L719–728,L1500–1506; WC:L284–307; GC:L45; GT:L69–75,L315–345 |
| Reverse WS / `maxPayloadBytes` | Same inbound WS cap; token/role/URL/reconnect/cap changes reconnect the socket. | Compatible; fixed 256 KiB currently. | WC:L116–119,L172–175; GT:L332–333 |
| Reverse WS / auth headers | Nonempty token sends Bearer Authorization; User-Agent OneBot/11 plus `X-Self-ID` and role headers. | Compatible; current gateway sends Bearer reverse token and its own self ID/Universal headers. | WC:L162–175; GT:L327–333 |

### Auth, TLS, heartbeat, event filtering, and transport reliability

| Concern | SnowLuma semantics / non-setting | WeChat-compatible policy / current status | Evidence |
| --- | --- | --- | --- |
| Incoming HTTP auth | Empty token permits all. Accepts exact Bearer, raw Authorization token, or `access_token` query. SSE uses same auth. | Compatible, but **do not weaken gateway**: it accepts Bearer or exactly one query token; supplied header wins, malformed/duplicate header fails; no raw-token header support. Prefer header clients and do not log token-bearing URLs. | U:L12–38; H:L411–437; GT:L24–43 |
| Incoming WS auth | Authenticate HTTP upgrade before normal connection allocation; Bearer or query; invalid rejected 401; recheck after upgrade. Token rotation revokes old connections, not just new handshakes. | Compatible; current gateway authenticates upgrade and checks exact same-origin browser Origin (or no Origin), but no live token rotation. | FC:L102–107,L134–164; GT:L45–57,L300–313 |
| Token write policy | New/changed inbound tokens ≥16 chars and acceptable strength/guessability. Unchanged legacy token, including same-item rename, is preserved. Empty token from remote client allowed only if target bind is loopback; local operator can clear. Outbound token not subjected to this inbound policy. | Compatible caution; current loader requires printable ASCII nonspace secrets and ≥16 chars for required credentials, not SnowLuma's guessability assessment. Never expose raw secrets on reads. | TP:L40–113; GC:L10–19 |
| OneBot server TLS | **No certificate/TLS fields in OneBot transport schema.** HTTP uses Node HTTP server; standalone WS binds a plain server. `https:` POST / `wss:` reverse URL provides client-side TLS. | Compatible; current gateway inbound is also plain HTTP/WS. Reverse proxy TLS is necessary for remote inbound exposure. A WebUI “TLS on” must never claim OneBot is encrypted. | T:L62–88; H:L3,L257–261; WS:L179–183; GT:L199,L293; GC:L33 |
| WebUI TLS | Separate system listener policy and uploaded PEM pair; fail startup rather than downgrade if TLS requested and pair unusable. Does not validate expiry in the pair helper. | Compatible, **not implemented** WebUI or listener TLS. Certificate validity/expiry must be shown separately if later supported. | TLS:L2–6,L29–85; SY:L65–79 |
| App heartbeat | OneBot instance emits heartbeat every **30,000 ms**, fixed constant, online/good status. Not a field in OneBot config. Event-capable WS bootstrap connect+enable+heartbeat. | Compatible; gateway env controls heartbeat 1,000..120,000 ms (default 15,000), sends lifecycle connect immediately and periodic heartbeat later, not identical bootstrap. | I:L90–91,L799–816; A:L136–155; GT:L179,L365–378; GC:L45 |
| WS ping/pong | Fixed 30 s pings; any incoming message/pong resets; max 2 missed intervals, roughly 90 s silence terminates. Applies forward and reverse, independent of OneBot heartbeat event. | Compatible. Gateway shares heartbeat timer with ping/pong, resets on pong, reaps at next interval if still not alive; there is no separate ping/missed-pong control. | U:L110–179; WC:L21–28,L193–210; FC:L166–176; GT:L154–160,L365–378 |
| SSE replay/keepalive | Downstream HTTP SSE enabled per listener: 256 events / 8 MiB replay memory, 8 MiB pending per client; comments every 15 s, retry 3 s; Last-Event-ID, invalid cursor 400, expired/future/foreign 409. Restart/token/report-policy change invalidates replay. These limits are not editable config fields. | Compatible, **not implemented** downstream. Do not claim native SSE cursor equals downstream OneBot replay cursor. | `../../../SnowLuma/packages/onebot/HTTP_SSE.md:L51–84` |
| User/group/event filters | No allowlist, blocklist, regex, keyword, event-type, or rate-filter fields in canonical OneBot config. Only formatting, self-report flag, status-command swallow, and role gate above. Debug subscribers see emitted events independently of adapter state. | Compatible future privacy policy, **not implemented** configurable filters. Current native intake's incoming/live/text restrictions are capability checks, not user filter settings. | T:L30–150; F:L1–67; NM:L75–88; GG:L55–76 |
| HTTP request cap / downstream buffering | Fixed HTTP 64 MiB and WS frame cap as above; no editable per-consumer delivery acknowledgement or guaranteed application delivery. | Current gateway fixed HTTP/WS 256 KiB; 1 MiB WS output buffer/HTTP output cap; 1 s WS flush deadline; 32 actions global, 8/socket; 32 inbound HTTP requests, 128 TCP sockets. These are **limits**, not existing settings. | H:L688–713; GT:L5–7,L99–124,L132–150,L187–190,L202–211,L282–295 |
| Delivery semantics | Adapter liveness, successful POST status, or socket write is not recipient delivery. | Gateway outbox clears after **any one event-enabled socket write succeeds**; not all clients, not app-level ACK, not per-client replay. Reverse reconnect does not retry actions. Preserve uncertain-send non-resubmission. | GT:L60–64,L173–175,L382–394; GG:L36–44 |
| General outbound network proxy | No HTTP proxy URL, SOCKS, local interface selector, DNS override, custom CA, or skip-verify field in inspected OneBot/global/runtime schemas. `trustProxy` below is inbound client-IP trust, not outbound routing. | Not implemented; do not advertise such controls or a TLS-validation-disable toggle. NativeClient refuses insecure HTTPS runtime setting `NODE_TLS_REJECT_UNAUTHORIZED=0`. | T:L62–150; G:L18–29; R:L6–28; IP:L71–122; GN:L35–52 |

## 3. Per-account non-transport settings and global QQ settings

| Field | SnowLuma default, validation, effect | Mapping to WeChat / inspected gateway | Evidence |
| --- | --- | --- | --- |
| `statusCommand.enabled` | true; normalized public write requires bool. Built-in pure-text exact trigger can reply with status; not consumer workflow configuration. | Compatible but **not implemented**; prefer management API/read-only status, not unsolicited chat replies. | C:L34–39,L738–740; `../../../SnowLuma/packages/webui/src/components/config/general-settings-tab.tsx:L46–60` |
| `statusCommand.swallow` | false; bool. Suppresses forwarding matching command while retaining local record/reply. Does not disable persistence. | Compatible but **not implemented**; no fake “filter commands” switch. | T:L101–110; C:L742–744 |
| `statusCommand.cooldownSeconds` | 5; 0 disables cooldown, per conversation. Loader coerces nonnegative integer and clamps to 31,536,000; restore enforces 0..31,536,000; normalized public assertion only enforces nonnegative integer (does not enforce same upper bound). | Compatible but **not implemented**; if independently added, unify documented bounds across writes/imports. | C:L34–41,L567–574,L746–752,L1313–1317 |
| `statusCommand.trigger` | `#sl`; nonempty single-line, max 32 UTF-16 code units. Loader trims and slices; canonical write rejects invalid length/newline; matching presented as trim + lowercase exact match. | Exact trigger/brand should not be reused. Compatible configurable command idea, **not implemented**, optional future consumer feature. | C:L34–43,L754–761,L1320–1326; `../../../SnowLuma/packages/webui/src/components/config/general-settings-tab.tsx:L64–78` |
| `historySync.enabled` | false; strict bool; next account lifecycle, **not immediate reload**. Silent login-time cloud backfill after 30 s, at most 3 groups + 3 private contacts, 20 messages/session, automatic request spacing ≥2 s; does not replay events or change QQ read state. Limits are fixed, not knobs. | **QQ-only exact cloud-history implementation**; compatible explicit history-import concept is **not implemented** in gateway. Current native events already have origin; only live incoming messages are forwarded, and initial cursor can deliberately skip existing history. Never enable a “sync all WeChat history” toggle without backend support. | C:L1215–1238; T:L134–138; HS:L14–21,L66–93; `../../../SnowLuma/packages/webui/src/components/config/general-settings-tab.tsx:L25–43`; GG:L55,L84–90 |
| `notifications.channelIds[]` | Empty; account opts into globally configured channels. Trimmed unique slugs ≤64 `[\w.-]+`; load skips bad entries; strict restore/write reject invalid shape/id. Last source wins list, not union. | Compatible, **not implemented**; opaque account IDs replace QQ UIN linkage. Alerting must not send WeChat chat messages implicitly. | C:L593–622,L773–786,L1241–1290; T:L147–150 |
| `rkey.fallbackServers[]` (global) | Empty = no third-party requests. Ordered deduplicated trimmed valid HTTP(S) URLs with host; malformed values dropped. Supplies short-lived QQ CDN rkeys when native fetch fails. | **QQ-only**, omit functional control. WeChat media credentials are not QQ rkeys. | G:L18–29,L32–66,L80–84; T:L116–132 |
| `musicSignUrl` (global) | Empty = built-in default; trimmed valid HTTP(S) with host, invalid normalizes to empty. Hot updates context. Legacy copy-up occurs only before global key is present; intentional empty key blocks re-migration. | **QQ-only** music-card signing; omit WeChat control. Do not imply generic webhook signing. | G:L21–29,L86–90,L166–198,L200–208; I:L273–278 |
| `videoUploadConcurrency` (global) | 1; strict integer 1..4, RangeError if invalid (load rethrows, POST 400); each new video upload snapshots it. | **QQ-only exact Highway behavior**; WeChat outbound media currently not supported. A future independently justified upload concurrency field must be tied to native backend capabilities, not this knob. | G:L24–29,L92–118,L135–138; VC:L1–18; S:L2167–2179 |

## 4. System, authentication, logs, storage, history, and network administration

### System/runtime fields and environment precedence

| Field / environment | Default and validation / application in SnowLuma | WeChat mapping / current gateway | Evidence |
| --- | --- | --- | --- |
| `webuiPort` / `SNOWLUMA_WEBUI_PORT` | 5099; disk normalizer accepts numeric strings/truncates to valid 1..65535 or default; API requires actual integer 1..65535. Env parsed and applied only in memory. Actual bound port may differ from desired; GET reports actual port. Save restart-required. | Compatible, **not implemented** separate admin listener. Do not overload existing OneBot port with an unauthenticated admin surface. | R:L33–34,L51,L84–88,L230–247,L258–282; SY:L23–31; S:L676–678,L1390–1404 |
| `webuiHost` / `SNOWLUMA_WEBUI_HOST` | `127.0.0.1`; disk/env trim; system API then validates TCP host. Restart-required. | Compatible, **not implemented** admin bind. Current OneBot host is separate and loopback by default. | R:L34,L53,L90–94,L250–256; SY:L33–39,L65–79; EX:L6–38 |
| `webuiTls.enabled` / API `tlsEnabled` / `SNOWLUMA_WEBUI_TLS` | false. API bool and requires valid uploaded cert/key before enabling; env boolean parser rejects invalid nonblank values. Listener fails closed when pair missing/bad. Restart-required. | Compatible, **not implemented** admin TLS. Do not suggest a switch until cert lifecycle and HTTPS server exist. | R:L54–56,L132–136,L361–372; SY:L41–47,L65–83; TLS:L75–85 |
| TLS certificate and key | Managed files `config/cert.pem`, `config/key.pem`, not editable paths in schema. Pair parsed/matched by secure context; expiry not checked. Upload restart-required; deletion blocked while saved TLS enabled. | Compatible, **not implemented**. Never read back private key; display metadata/fingerprint/expiry only. | TLS:L2–6,L29–73; S:L1386–1388,L1469–1519 |
| `trustProxy` / `SNOWLUMA_WEBUI_TRUST_PROXY` | `''` trusts TCP peer only. `1`, `true`, `all` trust all peers; `loopback` trusts loopback peers; otherwise comma-separated exact peer-IP strings, **not CIDR matching**. Picks X-Real-IP before first X-Forwarded-For when trusted. Raw string accepted at settings save; takes effect after restart. | Compatible admin rate-limit/security concept, **not implemented**. Never use “all” unless a controlled proxy strips client headers. Current OneBot does not rely on forwarded-IP identity. | R:L19–21,L57,L96–102; SY:L49–55; IP:L10–37,L71–122; S:L665–704 |
| `hookAutoLoad` / `SNOWLUMA_HOOK_AUTOLOAD` | false; booleans/coercible disk values. Env accepts 1/true/yes/on or 0/false/no/off, otherwise configured value. Auto-inject newly discovered QQ processes; initialized at startup. | **QQ-only**; do not add “auto-hook WeChat” to an HTTP/SSE gateway. Native daemon provisioning/login is external. | R:L9–12,L52,L318–339; CORE:L72–74,L233–248; GG:L23–35 |
| `updateSource.mode` | When absent, updater's default `auto`; modes auto/direct/mirror. Direct uses upstream; mirror uses chosen prefix; auto includes upstream plus configured mirrors. Not general network proxy config. | Compatible updater concept but **not implemented**; do not add update/install controls until signed/verified artifact workflow exists for this gateway. | R:L48–50; UP:L33–58; US:L8–45 |
| `updateSource.mirror` | Empty unless mode mirror; HTTP(S) URL ≤2048, no user/pass/query/fragment; normalized trailing slash removed. Required in mirror mode. | Compatible concept, **not implemented**. No reason to inherit SnowLuma release or mirror endpoints. | UP:L7–30,L49–58 |
| `updateSource.mirrors[]` | Required array max 16 in explicit update-source object; deduped URLs under same constraints. Absent entire source object uses updater's maintained default list (10 external mirrors at this snapshot), not a generic empty-list default. Saves to runtime and influences future update requests; update download/restart are separate operations. | Compatible opt-in egress control, **not implemented**. Prefer container/image/package update instructions for MVP, not remote executable fetch buttons. | UP:L45–58; US:L8–33; UR:L13–78 |
| `SNOWLUMA_WEBUI_TARGET` | Empty = no presentation target. Currently allowlisted target `maibot`, default style `millennium`, mode system. Host presentation has version/target/style/mode, validates registry values; null releases override. Not saved appearance preference. | Host overlay concept compatible, **not implemented**; target names/assets are product-specific and should not be copied. Saved user preferences must survive temporary effective host overlay. | WT:L1–46,L48–82; S:L639–640 |
| `SNOWLUMA_DEV_WEBUI`, `SNOWLUMA_DEV_MODE` | Build/dev-only WebUI enablement and special dev authentication mode respectively; exact `1` enables. Not production settings. | **Not implemented / intentionally exclude** production admin controls. Never add a production “disable authentication” development switch. | CORE:L104–106; AU:L22–26 |
| `SNOWLUMA_SESSION_RELEASE_DEADLINE_MS` | Default 10,000 ms, valid positive safe integer ≤N; retiring account may block replacement only within deadline, then ownership/release policy applies. | Compatible bounded shutdown concept. Gateway process shutdown deadline already fixed 10 s and transport close bound 1 s; not user-configurable today. | M:L50–100,L159–160; GI:L8–18; GT:L400–425 |
| `SNOWLUMA_DOWNLOAD_FILE_TIMEOUT_MS` | Default 60,000 ms; positive decimal integer ≤N, invalid/blank falls back with warning. Download-file action has independent fixed 1 GiB maximum. | Compatible bounded transfer concept, **not implemented** current text-only gateway. Do not mislabel native send timeout as media-download timeout. | EXT:L37–41; ENV:L13–33 |

### Admin authentication and security state (not ordinary editable JSON)

Only the source schema was inspected; **no credential store was opened**. SnowLuma's WebUI password/TOTP/session settings are separate from OneBot tokens.

| Item / fields | SnowLuma behavior | WeChat gateway mapping | Evidence |
| --- | --- | --- | --- |
| Password bootstrap | Fresh production startup generates bootstrap credentials or uses `SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD` (minimum 8 for env bootstrap); requires password change. Do not display/log a previously persisted hash as a password. | Compatible, **no admin auth/UI implemented**. Existing OneBot/native tokens do not establish browser-admin identity. Require an independent management credential flow if admin writes are introduced. | AU:L28–49; S:L680–697 |
| Password change rules | ≥10 chars, uppercase, lowercase, special non-whitespace, no whitespace. Password state includes hash, salt, must-change flag, generated/updated timestamps; those are managed records, not user settings. Successful password change revokes all sessions. | Compatible managed credential lifecycle; **not implemented** admin auth. Never make hash/salt/timestamps plain form fields. | AU:L42–62; S:L926–973 |
| Login session / rate limiting | In-memory bearer session expires after 24 h; 5 failures trigger 15 min per-IP lockout; proxy trust affects IP resolution. These are constants, not exposed duration controls. | Compatible, **not implemented**. Do not claim login/logout/session management from OneBot bearer token alone. | S:L130–145,L834–887 |
| 2FA enrollment / disable / recovery | Optional TOTP; 6 digits, 30 s, ±1 step; rejects same used step; 8 recovery codes; enrollment 10 min. Enrollment labels `issuer`/`accountName`; confirm needs password+code, disable accepts verified second factor, recovery regeneration requires proof. Other sessions revoked on state change. | Compatible, **not implemented**. Show unavailable, not an inert 2FA switch. | OTP:L11–15,L23–40,L54–86; S:L144–146,L986–1073,L1080–1120,L1124–1162 |
| Persisted TOTP managed fields | Wrapped secret `wrapSalt`, `iv`, `ciphertext`, `authTag`; `recoveryCodeHashes`, `lastUsedStep`, `label`. No plaintext secret readback to settings page; enrollment secret is transient output. | Security implementation detail, not a reusable source implementation or general settings panel. **Not implemented**. | OTP:L23–40,L89–125 |
| Backup/export credentials option | Export can explicitly include credentials; default query is not `credentials=1`; import is a separate privileged operation, not ordinary config save. | Compatible backup policy idea, **not implemented** management endpoint. For MVP document offline private backups; never include credentials/history in public research artifacts. | S:L1536–1567 |

### Logging, durable records, temporary storage, and cleanup

| Field / operation | SnowLuma default / validation / meaning | WeChat mapping / gateway gap | Evidence |
| --- | --- | --- | --- |
| `logMaxTotalMb` / `SNOWLUMA_LOG_MAX_TOTAL_MB` | 1024; integer 1..floor(MAX_SAFE_INTEGER/1,048,576). Aggregate **all managed files** under log root, not each account quota. API strict number; disk numeric strings accepted. Env locks UI save (409). Live transaction, no restart required for this policy. | Compatible, **not implemented** file log retention/quota in gateway. Use container log rotation until a real file sink exists. | R:L22–39,L58–64,L104–113,L284–301; LS:L99–145,L193–207; LR:L107–115 |
| `logRetainDays` / `SNOWLUMA_LOG_RETAIN_DAYS` | 7 calendar days; 0 disables **date-based** deletion, not size quota. Integer 0..floor(MAX_SAFE_INTEGER/86,400,000). Env locks UI; applies live with rollback. | Compatible logs only, **not implemented**. Do not apply this to durable WeChat history/outbox/idempotency records. | R:L24–25,L35–39,L65–70,L115–124; LS:L210–224 |
| `logPerUin` / `SNOWLUMA_LOG_PER_UIN` | false; duplicates account-scoped lines under per-UIN directories in addition to shared log; strict API bool; env bool validation. | Compatible account-tagged diagnostics, **not implemented**; use opaque account-safe labels and preserve no-body/no-token rule. | R:L26–27,L72,L126–129; LS:L227–233; LF:L936–938,L1000–1002 |
| `SNOWLUMA_LOG_DIR` | Default `logs`, resolved path; environment startup setting, not runtime JSON/UI writable path. | Compatible, **not implemented** gateway file sink. Directory choice requires private permissions and no arbitrary admin file access. | LF:L7,L777 |
| `SNOWLUMA_LOG_MAX_MB` | Default 50 MiB per log file rotation; positive integer within shared safe MB bound. Distinct from aggregate quota. | Compatible, **not implemented**. | LF:L8,L778–785 |
| `SNOWLUMA_LOG_FILE` | File logging on unless exact `0`; not the same as console level or retention policy. | Compatible, **not implemented** current JSON stderr diagnostics only. | LF:L805; GI:L7 |
| `SNOWLUMA_LOG_LEVEL` / `/api/logs/level` | Default info; trace/debug/info/success/warn/error; invalid env falls back info. API changes console/ring/subscribers live, not saved runtime config, not file sink level. | Compatible, **not implemented** configurable gateway levels. Current logger emits sanitized codes; do not introduce message-body debug logging. | L:L125–140,L166–200; S:L1859–1872; GI:L7,L29–32 |
| `SNOWLUMA_LOG_FILE_LEVEL` | Default debug; debug/info/success/warn/error only, invalid nonblank throws; no trace to file; independent of UI/console level and live changes. | Compatible sink separation, **not implemented**. Avoid a single misleading “log level” control. | L:L142–173 |
| `SNOWLUMA_TRACE_BUFFER` | Trace in-memory ring default 5000 entries; parseInt ≥100 accepted, otherwise default. Ordinary ring fixed 1000. Not persistent file retention or frontend max-lines. | Compatible bounded diagnostics, **not implemented** live log buffer/trace viewer. | L:L69–77,L120–121 |
| Durable message/media/reaction store | Per-account `data/<uin>/messages.db` and `reactions.db`; .json message path converted to .db. No message-retention-days setting in inspected schemas. Never equate durable DB with disposable cache. | Compatible; gateway ONEBOT_DB holds identity mapping/cursor/send intents/outbox under single-account binding. Preserve existing records; **do not add automatic deletion**. | I:L144–147; MS:L66–70; GC:L39; GG:L23–33,L77–79; `../../AGENTS.md:L6–10` |
| `SNOWLUMA_STREAM_DIR` | Default OS temp `onebot-stream`, managed upload/download subdirs; invalid override warns/falls back. Distinct temporary storage, not message DB. | Compatible future transfers, **not implemented**; currently text only. | ST:L22–33,L329–352 |
| Storage statistics | Log, temporary, per-account messages/media/reactions bytes; running account list used for safety; public log snapshot omits filesystem directory/redacts path errors. | Compatible, **not implemented** admin storage dashboard. Pending-event counts already available in gateway status; don't expose DB contents or arbitrary paths. | SM:L30–68,L88–92; LR:L76–86; GG:L18–20 |
| Manual cleanup | Explicit operation scopes logs/temporary/account/allAccounts; database category messages/media/reactions. Online account DB cleanup blocked 409; all-account action needs confirmation phrase; temporary cleanup skips active transfers; returns per-file failures/counts/bytes, not a settings toggle. | Compatible careful operations, **not implemented** and **not MVP for DB cleanup**. Gateway pending sends/cursor/idempotency mapping must never be cleared by a generic “clear cache” button. Require offline backup/recovery protocol first. | LR:L21–31,L164–214; SM:L13–23,L71–91 |

## 5. Global alert/notification settings (separate from OneBot HTTP POST)

SnowLuma `config/notifications.json` is global and per-account `channelIds` opt into it. It alerts account online/offline transitions, not every OneBot event. Every field below is a **compatible administration concept but not implemented in the gateway**. Webhook/email diagnostics must remain outside WeChat chat sending; enabling a channel must not create arbitrary recipient messages.

| Field | Default / validation / storage behavior | Evidence |
| --- | --- | --- |
| `version` | Managed value 1, not an operator selector. | NC:L18,L73–92,L374–384 |
| `debounceSeconds` | 30; clamp integer 0..3600; missing patch preserves existing value. | NC:L20–22,L374–384,L476–493 |
| `channels[]` | Empty; normalize/drop malformed channels; duplicate ID first wins; omitted array patch preserves current channels. | NC:L87–92,L304–385,L476–496 |
| `channels[].id` | Required trimmed slug ≤64 `[\w.-]+`; referenced by account opt-in. | NC:L24–29,L130–146 |
| `.name` | Defaults ID; string truncated to 128, trimmed, empty falls back ID. | NC:L30,L324 |
| `.type` | Default webhook if missing/empty; webhook/email only, unknown channel type dropped. | NC:L243–252 |
| `.enabled` | true; actual boolean or fallback. | NC:L289–290,L342–343; CO:L13–17 |
| `.url` | Required HTTP(S) for webhook; empty for email. No relation to OneBot POST endpoint. | NC:L148–155,L284–288,L330–345 |
| `.bodyTemplate` | Type-specific supplied default template; max 8192 characters. Renderer preserves unknown placeholders; JSON substitutions escaped when template parses as JSON. Templates are content, not executable scripts. | NC:L31,L97–119,L289,L342 |
| `.headers` | Webhook only; ≤16 case-insensitively unique valid header names ≤128, trimmed nonempty values ≤1024, no CR/LF; bad entries dropped. May contain secrets, so not ordinary readable admin state. | NC:L32–35,L157–204 |
| `.smtpHost` | Email required; trim, ≤253, no whitespace, slash or scheme. | NC:L79,L207–223,L260–266 |
| `.smtpPort` | Optional; clamped integer 1..65535; inference if omitted: 465 for secure, 587 otherwise. Out-of-range numeric input clamps, not a universal hard-reject contract. | NC:L84–85,L268–278; CO:L19–33 |
| `.smtpSecure` | Actual bool if supplied; otherwise true when port missing/465, false otherwise. This is SMTP transport mode, not OneBot/WebUI TLS. | NC:L270–278 |
| `.smtpUser` | Optional trim then truncate to 256. | NC:L80,L280–281 |
| `.smtpPass` | Optional preserve then truncate to 256; secret, never read back/log. | NC:L81,L282,L295 |
| `.from` | Required extractable address; trim/truncate to 1024. | NC:L82,L225–232,L260–266 |
| `.to` | Required parsed recipient list; trim/truncate to 1024 then join normalized addresses. | NC:L82,L234–241,L260–266 |
| `.subjectTemplate` | Email default subject, max 256, empty falls back default. | NC:L83,L298–300 |

The store caches normalized content and uses atomic writes; partial saves merge supported top-level sections (`NC:L388–497`). Treat the precise default template text as product-specific content, not something to copy. For a future independent gateway alert feature, start with opt-in structured metadata (health code, time, opaque account alias) and dry-run configuration validation; never include token, chat body, contact list, or backend response payload.

## 6. WebUI preference fields: exhaustive inventory, deliberately not gateway controls

These are **compatible UI concepts, all not implemented** in the inspected gateway (which has no WebUI). They are lower priority than secure/observable actual configuration. Retain distinctions between user preferences, effective host overlay, server-managed asset state, frontend display filters, and backend policy. Defaults/validation below are factual schema observations, not instructions to reproduce SnowLuma's visual design or catalogs.

Shared normalizers: booleans must actually be booleans or fallback (`CO:L13–17`); finite numeric strings are coerced, numeric bounds clamp, integer bounds truncate (`CO:L19–33`); enum invalid values fall back; ordinary IDs are trimmed nonempty slug/route strings ≤64 unless noted (`UI:L330–368`).

### `appearance.*` and `appearance.background.*`

| Field | SnowLuma default and validation / meaning | Evidence |
| --- | --- | --- |
| `mode` | system; light/dark/system. | UI:L220–227,L627 |
| `accentMode` | preset; preset/custom. | UI:L222,L628–632 |
| `accentPreset` | sky; valid ID max32, frontend owns catalog. | UI:L223,L633 |
| `accentCustom` | #38bdf8; hex #RGB/#RRGGBB/#RRGGBBAA. | UI:L224,L344–347,L634 |
| `accentScope` | global; sidebar/global. | UI:L225,L635–639 |
| `darkIntensity` | soft; soft/black. | UI:L226,L640–644 |
| `palette` | default; allowlist default, four Catppuccin flavors, three Rose Pine flavors, Nord, Everforest dark/light. Full palette can determine light/dark independently of mode. Product palette names/assets should not be copied into new UI. | UI:L47–60,L227,L645–661 |
| `sidebarStyle` | follow; follow/panel/accent. | UI:L228,L662–666 |
| `background.type` | none; none/solid/gradient/image; image becomes none unless trusted server image exists. | UI:L209–218,L593–605 |
| `background.color` | #0ea5e9; supported hex forms. | UI:L211,L609 |
| `background.gradient` | none; validated frontend-catalog ID. | UI:L212,L610 |
| `background.imageOpacity` | 0.15; clamp 0..1. | UI:L213,L611 |
| `background.imageBlur` | 0 px; clamp 0..40. | UI:L214,L612 |
| `background.hasImage` | false; server-managed only, plain config POST cannot forge. | UI:L18–21,L215,L539–576,L615 |
| `background.imageMime` | empty; trusted stored PNG/JPEG/WebP only, invalid MIME makes no-image state. | UI:L216,L554–576,L616 |
| `background.imageVersion` | 0; trusted nonnegative safe integer, bumps on upload for cache busting. Delete clears image state without pretending an upload. | UI:L217,L559,L617,L916–978 |
| Background upload/delete | Separate mutation, ≤5 MiB, magic-byte verified PNG/JPEG/WebP; not a URL-fetch wallpaper service or arbitrary file browser. | UI:L28–33,L875–913; S:L2218–2254 |
| `fontSans`, `fontMono` | default/default; validated preset ID; custom selects separately supplied font family. | UI:L230–233,L668–671 |
| `fontSansCustom`, `fontMonoCustom` | empty; trimmed ≤200 letters/numbers/spaces/approved font punctuation; unsafe CSS declaration syntax rejected. | UI:L370–395,L669,L671 |
| `uiScale` | 1; clamp 0.9..1.2. | UI:L234,L672 |
| `radius` | 0.75 rem; clamp 0..2. | UI:L235,L673 |
| `density` | cozy; cozy/compact. | UI:L236,L674 |
| `reduceMotion` | false; soften animation. | UI:L237,L675 |
| `disableMotion` | false; hard disable, distinct from reduceMotion. | UI:L238,L676 |
| `customPointerSystem` | false; cosmetic pointer. | UI:L239,L677 |
| `customContextMenu` | true; UI menu, not protocol behavior. | UI:L240,L678 |
| `highContrast` | false. | UI:L241,L679 |
| `sidebarPinned` | false. | UI:L242,L680 |
| `timeFormat` | 24h; 12h/24h; presentation only, not event timestamp units. | UI:L243,L681 |
| `pollInterval` | 3000 ms; clamp 0..60000, zero pauses dashboard polling, **not heartbeat or native event ingestion**. | UI:L116–117,L244,L682 |
| `customCss` | Empty; string truncated to 50,000 chars, post-auth only; public appearance strips it, safe-mode URL can bypass. High-risk cosmetic feature, not MVP recommendation. | UI:L118–124,L245,L683–686,L860–865 |
| `cssVars` | Empty map; fixed token-key whitelist (background/foreground/card/popover/primary/secondary/muted/accent/destructive/success/warning/border/input/ring/sidebar families), safe color value ≤128, rejects unknown/unsafe tokens. Public-safe subset, not arbitrary CSS. | UI:L125–131,L246,L404–483,L687 |

### Layout, pages, and frontend-only log filters

| Field | SnowLuma default and normalization | Evidence |
| --- | --- | --- |
| `version` | Managed 1. | UI:L35,L198–203,L752–762 |
| `layout.overviewBlocks[]` | Desktop defaults stats/connections/alerts/host/sessions visible; frontend reconciles known widgets and migration. | UI:L249–255,L305–316,L691–698 |
| `layout.overviewMobile[]` | Separate mobile order: status/accounts/processes/host/uptime stat tiles then connections/alerts/host/sessions. Does not modify desktop coordinates. | UI:L257–270,L691–698 |
| `layout.navItems[]` | Default visible route entries `/`, `/processes`, `/config`, `/logs`, `/settings`; presentation only, not access control. | UI:L272–278,L691–698 |
| `layout.topbarItems[]` | Default visible status/theme/kiosk; menu/title/logout essential items stay client-pinned. | UI:L280–287,L691–698 |
| Every layout item `.id`, `.visible` | Valid ID required and deduped first wins; visible defaults true. Array with no usable item falls back to default rather than empty UI. Unknown widget semantics remain frontend-owned. | UI:L486–535 |
| Every layout item `.x`, `.y`, `.w`, `.h` | Optional; if any finite coordinate exists, normalize all: x 0..50 default0, y 0..1000 default0, w 1..12 default1, h 1..100 default1; integer clamp. | UI:L508–516 |
| Every layout item `.config` | Optional plain object JSON size ≤4096 chars; backend does not interpret widget keys. Not protocol configuration. | UI:L147–152,L518–527 |
| `pages.defaultRoute` | `/`; validated route/ID. | UI:L291–303,L737 |
| `pages.processesSort` | pid; validated ID, client display only. | UI:L301,L746 |
| `pages.configTab` | Empty = first tab; string truncated 64, not network selection policy. | UI:L302,L747–748 |
| `pages.logs.visibleLevels[]` | trace/debug/info/success/warn/error; only known values retained; empty/invalid selection falls back to all. **Display filter only**, not backend logger level or disk retention. | UI:L174–185,L289–300,L730–745 |
| `pages.logs.maxLines` | 1000; integer clamp 100..5000 live view ring, independent of server rings. | UI:L178,L295,L740 |
| `pages.logs.autoScroll` | true; bool. | UI:L296,L741 |
| `pages.logs.wrap` | true; bool. | UI:L297,L742 |
| `pages.logs.highlightRules[]` | Empty; max20; keyword trim/truncate50, empty dropped; color string truncated32 (not same strict color helper as appearance). | UI:L298,L701–727,L743 |
| `pages.logs.preset` | custom; dev/ops/minimal/custom. Client owns preset bundle; backend only stores ID. | UI:L183–185,L299,L744 |

## 7. Actual current gateway configuration: every supported environment field

**This is the real settings surface today.** `loadConfig` returns one immutable-at-startup configuration; `src/index.js` loads it once. There is no editable persisted settings API, admin account, settings page, live per-field apply result, or admin log/storage/backup service. Do not render enabled controls for those missing backends. The following are startup/deployment settings, not claimed saved browser settings.

| Environment field | Current default / validation | Admin representation / practical recommendation | Evidence |
| --- | --- | --- | --- |
| `WECHAT_ACCOUNT_ID` | Required nonempty string, ≤256 UTF-8 bytes; forbids space/control/DEL/slash/backslash. Opaque native account ID, not numeric UIN or inferred self ID. | Restart-required; show validated account alias/binding, do not coerce into QQ account format. Changing account requires deliberate DB identity migration/new private DB. | GC:L22–23; GG:L23–33 |
| `WECHAT_URL` | `http://127.0.0.1:6174/`; NativeClient validates absolute HTTP(S), no credentials/query/fragment/control/backslash/dot traversal; HTTP only literal localhost/127.0.0.1/[::1]; HTTPS must not disable verification. Adds trailing slash. | Restart-required; local backend default. Show sanitized origin/base path only. Do not provide “ignore TLS errors”. | GC:L38; GN:L35–52 |
| `WECHAT_TOKEN` / `WECHAT_TOKEN_FILE` | Required secret; loader requires ≥16 chars, max4096 printable nonspace ASCII; value and nonempty file choice mutually exclusive; file strips one trailing line ending. | Write-only secret/source indicator; recommend mounted private file. Never echo token/file contents or arbitrary environment. | GC:L10–19,L24 |
| `ONEBOT_ACCESS_TOKEN` / `_FILE` | Same required-secret rules. | Use independent random token, private file, rotate with controlled restart; no empty-token production UI. | GC:L10–19,L25 |
| `ONEBOT_HOST` | `127.0.0.1`; only 127.0.0.1/::1/0.0.0.0. | Restart-required. Keep loopback outside containers; 0.0.0.0 only behind deliberately controlled exposure/TLS proxy. | GC:L26–27 |
| `ONEBOT_PORT` | 5700; safe integer 0..65535; 0 is ephemeral. | Restart-required; production prefer stable nonzero port, show actual bound port separately. | GC:L5–8,L43; GI:L27 |
| `ONEBOT_REVERSE_URL` | Missing/empty disables outbound reverse WS. ws/wss only, no URL username/password/query/fragment; ws allowed loopback only. | Restart-required optional endpoint; no extra outbound connector list/role controls. No automatic reconnect action replay. | GC:L28–34; GT:L323–350 |
| `ONEBOT_REVERSE_TOKEN` / `_FILE` | Optional secret, same printable/max checks but **no ≥16 minimum** when optional; empty falls back to inbound access token. | Write-only; recommend separately generated ≥32 random bytes despite weaker optional loader minimum. Explicitly reveal fallback relationship, not value. | GC:L10–19,L44 |
| `ONEBOT_DB` | `./data/gateway.sqlite` resolved to absolute path. Store owns private DB/lock; one process per DB. | Restart/offline-only relocation; not arbitrary browser file picker. Preserve history, outbox, idempotency intent and mappings. | GC:L39; GS:L95–110; `../../AGENTS.md:L7–10` |
| `WECHAT_INITIAL_CURSOR` | Default null; when provided decimal string 1..19 digits. Applied **only when stored cursor is `0`**; nonzero seed explicitly skips earlier source history, not history sync. | Dangerous bootstrap-only field, not a reset slider. Read-only thereafter; require explicit gap acknowledgement before any newly initialized use. | GC:L35–36; GG:L84–90 |
| `ONEBOT_MAX_PENDING` | 10000; integer 1..100000. Bounded durable pending-event outbox; full condition interrupts intake without silently dropping/ACKing unpersisted events. | Restart-required capacity; show pending count and blocked state. Do not silently raise or clear records. | GC:L40; GG:L77–80,L111–120 |
| `WECHAT_SEND_TIMEOUT_MS` | 30000; integer 1..120000. Native send deadline, not event report/reconnect timeout. | Restart-required; keep default unless measured backend needs change. Timeout must preserve uncertain send; no “retry all failed sends” control. | GC:L41; GG:L94–95; `../../AGENTS.md:L7` |
| `WECHAT_REQUEST_TIMEOUT_MS` | 10000; integer 1..120000. Native control/read timeout. | Restart-required; distinct from send and native stream idle limits. | GC:L42; GG:L12–13 |
| `ONEBOT_HEARTBEAT_MS` | 15000; integer 1000..120000; shared OneBot heartbeat and WS ping cadence. | Restart-required; show exact combined effect. Do not claim separate heartbeat-vs-pong tolerance fields exist. | GC:L45; GT:L365–378 |

Additional **internal constants / embedding seams, not environment settings**:

- Reverse reconnect 1,000 ms, max connections 32 from loader; embedding transport clamps inbound max connections to 1..32 and reconnect delay 10..30,000. No `ONEBOT_RECONNECT_MS` or `ONEBOT_MAX_CONNECTIONS` exists (`GC:L45`; `GT:L67–75`).
- Native stream retry starts 250 ms and doubles to 30 s; status monitor defaults 15 s (`config.statusIntervalMs` internal seam), event drain poll 200 ms. No public environment setting for these in loader (`GG:L97–98,L100–125`).
- NativeClient constructor default response cap 8 MiB, stream idle 45 s; native SSE frame 1 MiB, page cap 10,000. These are not editable gateway env fields (`GN:L3–4,L88–96`).
- HTTP health GET `/healthz` is unauthenticated but returns only boolean online/good; it is not a configuration/status-admin endpoint (`GT:L215–224`).
- Current source emits only incoming live text with explicit unsupported notices, no self-report, history-backfill, outbound-media, event filter, downstream SSE, POST reporting, or format controls (`GG:L46–78`). Those absences must not be disguised with a polished settings form.

## 8. Practical independent admin MVP and full-settings recommendation

### MVP that can be honest now

1. **Deployment reference, not pretend write UI.** Document the actual environment table above, mounted secret-file option, loopback/TLS-proxy deployment, database ownership, one-account binding, controlled restart, offline backup and restore. Present startup/environment origin and actual health readouts without claiming browser persistence. Container log rotation is operational configuration, not an invented gateway file-log setting.
2. **Read-only operational facts** if an admin backend is independently specified and implemented later: gateway/backend version/API compatibility, sanitized native endpoint, current account binding, actual listener address/port, reverse configured/connected/reconnecting/error code, heartbeat cadence, native event cursor/gap/stream health, pending outbox count/capacity, last sanitized error, uptime, supported and unsupported actions/events. Health must reflect source stream and backend identity, not only HTTP listening (`GG:L18–35,L100–130`).
3. **First real editable settings** should be exactly the supported nonsecret startup fields plus write-only token replacement, explicitly restart-required. Do not promise zero-downtime hot reload. Persist with private permissions and atomic replacement; validate the complete candidate before durable write; show redacted diff, validation failures, saved revision, effective revision, env-lock source, and restart-needed. These write endpoints, saved schema, and authentication do **not exist yet** and are not delivered by this research.
4. **Independent admin security first:** separate admin auth from OneBot/native secrets, loopback-only management listener by default, no cross-origin write authorization, rate limiting, strong session revocation, redacted audit events. Any restart should gracefully drain inflight actions without resubmitting uncertain sends. Do not import SnowLuma password/TOTP implementation or UI.
5. **No chat-side automation as admin convenience:** no status-command reply switch, notification “send to WeChat” test, history-sync toggle, message-retry queue button, or clear-database button. Such controls require independent native capability, idempotency, destination consent, and recovery specification.

### Completeness after a real settings backend exists

The following is a requirements backlog, **not a claim of implementation**. Each settings group must exist only when a validated backing behavior and isolated test exist.

| Admin group | Full real settings / facts to expose | Required truth/safety boundary |
| --- | --- | --- |
| Native backend | Sanitized base URL, opaque account binding, write-only token+source, request/send deadlines; health/API/server/account identity and source stream diagnostics. | Reject insecure remote HTTP or disabled TLS verification; account/DB binding changes offline; do not guess backend capabilities. |
| Inbound OneBot | Current host/port/token rotation; actual bound endpoints and HTTP+WS modes. Later named listeners may have explicit host/path/role/enable state and bounded payload limits. | Preserve existing secure defaults; reject collisions and unsupported fields; no extra listener appears implicitly. TLS proxy versus native listener TLS clearly distinct. |
| Outbound reverse WS | URL, separate token/fallback source, enabled state, role only once implemented; fixed reconnect/ping constants visible as facts or independently configurable with bounds. | URL policy, TLS verification, sanitized last failure/next retry, no replayed actions. Connection health is not business delivery. |
| HTTP event POST (later) | Named endpoint, enabled, URL, signature secret, timeout, report policy, last attempt/status; any retry/queue semantics only after independently specified persistence/idempotency. | Absent today. Distinguish event transport from native API and alerts. A 2xx is receiver acceptance, not WeChat delivery. |
| Downstream SSE (later) | Enable, shared auth/binding, replay capacity/bytes/slow-reader cap only if actually configurable; cursor and gap protocol documented. | Absent today. Durable native intake cursor cannot be reused as a generic downstream replay guarantee. |
| Events / compatibility | Current emitted classes and unsupported reason codes, array format, self messages unavailable; later privacy allow/deny policy only with a real filter evaluator and persistence semantics. | No fake QQ notices/actions, no dropped unsupported event without notice. Filters should define whether exclusion occurs before/after durable intake and native ACK. |
| History / storage | DB path as deployment fact, schema/migration health, logical counts/size, cursor and outbox high-water; offline backup procedure. Temp media only when native media support exists. | No automatic history/outbox/idempotency deletion; manual cleanup needs explicit scope/backup/online interlock/audit and must not break stable ID mapping. |
| Diagnostics | Sanitized structured code logs; configured sink levels/rotation only after logger supports them; separate display filters and server policy. | Never tokens, message bodies, unredacted native exceptions/URLs, TOTP secrets or arbitrary environment dumps. |
| Admin/system | Separate bind/TLS certificate metadata/trusted-proxy exact policy/session control, saved/effective/env-locked/restart state; optional backups with explicit secret inclusion. | Not delivered today. No code-update/mirror controls without artifact provenance and recovery. No frontend-only success toasts for failed saves/applies. |
| Preferences | Minimal time format/accessibility/log-view preferences stored independently after core management works. | Cosmetic state must not overwrite security/network settings; no copied SnowLuma themes/assets or product target registries. |
| Alerts (later) | Disabled by default, metadata-only channels, transition debounce, per-account opt-in, write-only secrets. | Absent today. Test operations are explicit egress and must never send to real WeChat chats without independently confirmed destination. |

Suggested production baseline for the **existing** gateway: explicit loopback OneBot host, stable port5700 unless deployment assigns another, local native URL6174, required opaque account ID, independent high-entropy native/inbound/reverse secrets via private mounted files, private persistent DB volume with single-process ownership, max-pending10000, request10000/send30000/heartbeat15000 ms, no reverse URL unless needed, WSS for nonloopback reverse, and **no initial cursor override unless consciously bootstrapping past history**. This is guidance using documented defaults, not credentials or a deployment performed by this task. Remote inbound access requires an intentionally secured TLS proxy/network policy, and availability must not be confused with authorized WeChat recipient delivery.

## 9. Acceptance and implementation completeness checklist

### Research coverage completed

- [x] Read SnowLuma and gateway target AGENTS; first semantic discovery in English, then exact source inspection.
- [x] Source-available boundary recorded; no code/assets/native copying or SnowLuma changes; no credentials/live accounts/services/browser/install operations.
- [x] All four canonical network lists, common fields, HTTP/POST/forward/reverse-specific fields, default-vs-parser differences, payload limits, and legacy input aliases inventoried with path+line references.
- [x] Auth/signing/TLS distinctions, fixed reconnect and heartbeat/keepalive rules, SSE replay, role gating, and absence of generic filters/proxy controls documented.
- [x] Account status command/history/notification opt-in and all three global QQ protocol settings inventoried and mapped with reasons.
- [x] Runtime/system listener/proxy/update/deployment fields, admin authentication/security lifecycle, logs/storage/temp/history/manual-cleanup boundaries covered.
- [x] Every UI appearance/background/layout/page/log-display preference field covered without suggesting source/assets reuse or confusing it with a runtime control.
- [x] Every current gateway environment field, secret-file companion, internal constant/seam and persistence/apply gap recorded.
- [x] Practical existing deployment baseline, honest admin MVP and full-settings backlog separated from delivered functionality.

### Gates for future implementation (not done by this research)

- [ ] Independent specification/legal approval where needed; no source-derived implementation or asset reuse.
- [ ] Admin authentication, explicit management bind/TLS/reverse-proxy threat model, redacted audit, session invalidation before write controls.
- [ ] Versioned strict saved schema, complete field inventory, unknown-key rejection, private atomic persistence, no secret readback, env provenance/locking, optimistic revision/concurrent update handling.
- [ ] Saved/effective/actual-bound/restart-needed states and separate save/apply failures, including offline account and partial apply/rollback paths.
- [ ] Real transport add/edit/disable/rebind with bind collision checks, per-account isolation, credential revocation and bounded shutdown; no implicit endpoints.
- [ ] Fixed-vs-configurable limits accurately labelled and validated, including HTTP body vs WS frame vs output queue; app heartbeat vs ping/pong separate semantics.
- [ ] Tests with temporary DBs and fake HTTP/SSE/WS for invalid configs, tokens/files, remote TLS requirements, env overrides, concurrent saves, bind failure, stale sockets, backpressure, gaps, restart and uncertain sends.
- [ ] Actual settings endpoints backed by real runtime behavior before enabling UI controls; unsupported QQ/media/history/notification features explicitly unavailable.
- [ ] Verify no history/outbox/idempotency mappings are deleted or uncertain sends automatically replayed; backup/recovery tests precede any storage mutation UI.
- [ ] Run gateway-required `npm test`, `npm run check`, and isolated container smoke test for any later implementation changes; independently verify live behavior only after explicit destination consent.

## Verification and limitations

This task changed only this Markdown report. Verification is limited to cited source existence/line ranges, configuration-field coverage against schemas/loaders, and report whitespace/reference checks. A read-only local checker passed all 48 source-alias paths, 345 source citations/ranges, 38 key field-presence checks, Markdown row closure, and trailing-whitespace checks. No runtime tests, build, container smoke, network requests, user account access, or live messaging were run: they do not validate a source-only prose inventory and would exceed this task's research-only scope. This report does not claim live TLS validity, connection health, native media/history capability, notification delivery, account availability, successful hot reload, or recipient delivery. If an upstream SnowLuma issue is desired, its AGENTS requires the user to submit manually through the GitHub issue web form; no issue/PR was created here.
