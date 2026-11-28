# agent-wechat v3.2.1 upstream audit

Target: `v3.2.1`, commit `807044926db334f38f09cffc280f6a72cd5d0a3a`.
Prototype baseline: `bf0400a3b3cde46727e38952752642f718d7ea63`.
This audit uses local immutable Git objects, not a running account. No real login,
send, upstream build, checkout or upstream file modification was performed.

## Sources and counting

The authoritative route/schema references are the tagged
`interfaces/http/routes.txt`, `interfaces/http/openapi.json` and
`packages/native-client-rust/crates/wechat-api/src/{lib,actions,media,contracts}.rs`.
Event production was checked in `wechat-core/src/sync_projection.rs` and
`big_xml.rs`, using the same prefix under `packages/native-client-rust/crates/`.
The tagged `interfaces/http/asyncapi.json` describes **calls WebSockets only**;
it does not define the SSE message payloads. `NativeEvent` in OpenAPI and the
Rust producers define those payloads.

There are **24 existing HTTP call forms**, including SSE establishment, plus
**2 added read forms**. The four SSE handling rows below include the explicit
error frame and the catch-all for ignored event kinds. Of these **30 total
rows, 8 changed or were added** (6 changed, 2 added); the other 22 need no
behavior change. Shared error-policy and packaging changes are counted separately.
The group-members list helper is audited even though no current action uses it.
Multiple consumers of the same method/path are one call form.

## Common transport and error contract

Every request sends `Authorization: Bearer <private token>` to the configured
base URL; account/path identifiers and query values are escaped independently.
JSON POSTs send `Content-Type: application/json`. No redirects are followed,
credentials and response error text are never logged, and HTTP transport calls
remain single-attempt. `NativeClient` accepts JSON responses; `ManagerNative`
also sends `Accept: application/json` and validates that response content type.
QR and avatar requests override Accept as listed below. Paths are relative to
the configured base; `{a}` is the exact account ID.

Errors use `{error:{code}}`, with status preserved. Existing native transport
codes include `invalid_input`, `invalid_response`, `request_failed`, `timeout`,
`aborted`, `response_too_large`, `redirect_forbidden`, pagination errors and
SSE framing/idle errors. These are local transport/validation outcomes, not
claims of upstream rejection. Unknown codes remain sanitized machine codes.
Manager transport errors use `native_*` names and its fixed allowlist, never
arbitrary upstream text. Its existing allowlist covers authorization, account
lookup/alias conflict, login challenge/identity/device failures and profile
read failures. This change also preserves `idempotency_key_expired`,
`operation_expired`, `media_queue_full`, `media_cancelled`, `voice_cancelled`
and `media_job_not_retryable`.

| Upstream result | Old classification | v3.2.1 / change made |
| --- | --- | --- |
| 503 `media_queue_full` | Generic request failure | `retryable=true`, `retryWithBackoff=true` in both client error classes; no immediate transport retry. Media queue admission callers can back off when implemented. |
| 410 media/voice cancellation | Generic failure | `retryable=false`, `cancelled=true`; final cancellation. |
| 409, including `media_job_not_retryable` | Preserved status, no explicit retry policy | `retryable=false`, `retryWithBackoff=false`; never retry. |
| 410 `event_cursor_expired` | Fatal intake gap | None: not a media cancellation, no retry or cursor reset; unhealthy and intake halted. |
| Unknown send outcome / lost POST response | `1504`, durable `needs_review` | None: lookup by original key only, never automatically POST again. |
| 409 `idempotency_conflict` on a send | Durable conflict, OneBot 1400 | None: cannot be cleared by status/restart/repeated same-key request. |

## HTTP calls

`read`, `send`, `login`, `media`, `admin` below are upstream token scopes.
No Idempotency-Key is sent unless the row says so. Unspecified query and body
mean neither is sent. All response fields read by current consumers are listed;
additional upstream fields are ignored. C = changed, A = added, N = no change.

| Call / scope | Old request and response fields read | v3.2.1 contract | Change made |
| --- | --- | --- | --- |
| `GET /v1/status` / read | Read `serverId`, `version.apiVersion`; manager additionally `state`, `version.product/backend/capabilities`; bundled supervisor additionally `pid`, `dataDir`, `ownershipGeneration` | `NativeStatus`/`NativeIdentity`, state `ready`; all fields remain present | N; fixtures now include full version identity; supervisor ownership checks remain. |
| `GET /v1/accounts/{a}` / read | Read `id`, `ownUsername`, `authenticated`, `connection`; manager also `alias` | Same fields in account status | N; account/server identity binding remains. |
| `GET /v1/accounts/{a}/threads?limit=1` / read | Read `asOfEventCursor` string for explicit bootstrap inspection | Page boundary is still `asOfEventCursor` | N; never silently seed from newest on intake. |
| `GET /v1/accounts/{a}/contacts` / read | Query only `cursor` on later pages; read `items[].id/nickname/displayName/remark/relation`, tombstone `deleted/version`, `nextCursor` | Defaults to saved friends; `relation=all` selects the full saved catalog; filters must persist across pages | **C**: explicitly request `relation=all` on every page to preserve prototype catalog behavior. |
| `GET /v1/accounts/{a}/groups` / read | Query optional `cursor`; read `items[].id/displayName/name`, tombstones, `nextCursor` | Same paginated group representation | N. |
| `GET /v1/accounts/{a}/groups/{room}/members` / read | Helper: query optional `cursor`; read item identity, tombstones and `nextCursor` | Same page envelope and `NativeGroupMember` | N; group card enrichment uses the added exact lookup below. |
| `GET /v1/accounts/{a}/contacts/{id}` / read | Read `id`, nickname/displayName, alias, remark/relation; inbox/filter also `classification.category` | `NativeContact`; 404 is missing cached data | N; optional catalog enrichment continues to degrade gracefully. |
| `GET /v1/accounts/{a}/groups/{id}` / read | Read `id`, `displayName` (legacy `name` fallback) | `NativeGroup`, same fields used | N; no invented member counts. |
| `GET /v1/accounts/{a}/messages/{id}` / read | Read `id`, `accountId`, `threadId`, `senderId`, string-or-null `serverId`, `direction`, numeric `type`, `body`, `createdAt`, `mentions`, `recall` | `NativeMessage`; `media` is **always empty**, attachments are on separate media routes; mentions is `{state,userIds,self,all,source}` | N in client behavior: current exact-identity checks and live reads remain; fake messages/mention assertions updated to actual shape, `version` preserved. |
| `POST /v1/accounts/{a}/sends` / send | Required `Idempotency-Key`; body `{threadId,text}`; read `id/accountId/destination/state/localMessageId` | Omitted `kind` still means text; 202 `NativeSendIntent`; explicit non-text kinds can return `MediaJob` | **C** in caller: queued/submitting state no longer becomes uncertain at the local deadline; return OneBot async (retcode 1) and leave the record inflight. Intent is still persisted before POST. |
| `GET /v1/accounts/{a}/sends/{id}` / send | Read `NativeSendIntent` identity/state/local projection ID | Same text-send lookup; queued/submitting are known pending, `needs_review` alone names an unknown upstream result | **C** in caller: poll only within the local wait budget, then return async for every nonterminal state; failed/cancelled terminate; accepted still requires exact outgoing projection to claim text success. |
| `GET /v1/accounts/{a}/sends/by-idempotency-key?key=...` / send | Read `id/accountId/destination/state/localMessageId`; key only in escaped query | Returns `NativeSendIntent` **or `MediaJob`**, the latter uses `threadId`, `kind=send`, `result.messageIds` | **C**: accept either identity shape; poll recovered media jobs through `/jobs/{id}`; status inspection succeeds with `status=ok`, `retcode=0`, durable `state` and nullable `message_id`, including pending/failed/needs_review records. |
| `POST /v1/accounts/{a}/consumers/onebot-v11/ack` / read | Body `{cursor:<decimal string>}`; response ignored (200 JSON or 204 accepted by client) | `EventAckRequest`; ACK only records consumer progress | N: outbox and cursor commit in one transaction before ACK; full outbox withholds ACK. |
| `GET /v1/accounts/{a}/events/stream?after=...` / read | `Accept: text/event-stream`, no Last-Event-ID; parse `id`, optional `event`, multiline JSON `data` | Explicit `after` remains supported; 15-second comments keep idle stream alive; 410 can occur before headers or as an SSE error frame | N for request/resumption; future event payload handling is listed below. |
| `GET /v1/accounts` / read | Manager reads `items[]` account status (id/alias/ownUsername/authenticated/connection) | Same envelope, scoped to authorized accounts | N. |
| `POST /v1/accounts` / admin, all-account authority | Body `{id,alias}`; no key; read `id`, `storageMode=managed`, then GET account | Same 201 managed account result | N: unkeyed create uncertainty remains durable and is reconciled by GET only. |
| `POST /v1/accounts/{a}/login-attempts` / login | Key is persisted unique `requestId`; body `{strategy,qrRefresh:{mode,maxRefreshes},allowQr,forceQr,timeoutSeconds,computerName}` | Same optional fields; 202 `NativeOperation`; finished login keys are eligible for seven-day retention cleanup (active login keys remain) | N: each new receipt/replacement already has a fresh key; retries of the same receipt retain its key. New tests prove both cases. |
| `GET /v1/accounts/{a}/login-attempts/{id}` / login | Read `id/accountId/kind/state/updatedAt`, `result.qrGeneration/expiresAt/qrAvailable`, safe metadata `lanChallenge/reason/code/method`, authentication uncertainty flags | Same `NativeOperation` login representation | N; unrecognized safe state strings continue through to the manager. |
| `DELETE /v1/accounts/{a}/login-attempts/{id}` / login | No body/key; same operation fields | Still supported alongside `POST .../{id}/cancel` | N; no route migration necessary. |
| `GET /v1/accounts/{a}/login-attempts/{id}/qr?generation=N` / login | `Accept: image/png`; PNG bytes only | Same generation fence; 404 unavailable / 409 superseded | N; operation is re-read around QR fetch to reject superseded challenges. |
| `POST /v1/accounts/{a}/disconnect` / login | No body/key; read `state=disconnected`, `trustRetained=true` | Same response and trust-retaining action | N. |
| `POST /v1/accounts/{a}/auth/logout-local` / login | No body/key; read `state=logged_out`, `serverRevocation=not_requested` | Same local-only logout response | N. |
| `GET /v1/accounts/{a}/avatars/{id}` / media | Inbox: `Accept: image/png, image/jpeg, image/webp, image/gif`; read bytes/content type; 404 means unavailable | Same cached avatar GET, never refreshes/downloads | N. |
| `GET /v1/accounts/{a}/messages?limit=N` / read | Inbox: limit 1–100; `items[].id/accountId/threadId/senderId/type/direction/body/createdAt/recall/deleted`, `nextCursor`, optional `asOfEventCursor` | Same page envelope; upstream limit allows 1–200 | N; current UI read limit remains a supported subset. |
| `GET /v1/accounts/{a}/groups/{room}/members/{username}` / read | Not called before | `{groupId,username,state,coverage,member}`; member has id/username/nickname/roomDisplayName | **A**: enrich group event/get_msg sender; card uses `roomDisplayName || nickname || native ID`; absent member/catalog failure falls back without stopping intake. |
| `GET /v1/accounts/{a}/jobs/{id}` / send for send jobs | Not called before | `MediaJob`: identity `accountId/id/kind/threadId`, `state`, `phase`, `result.messageIds`; failures can carry `reason`, `result.cdnUploadFailure` | **A**: read-only poll recovered send jobs using their real shape; no job retry/resubmit requests. Failure details pass through the client without logging bodies. |

## SSE kinds

The data envelope is `{cursor:<decimal string>,kind,createdAt,data}`. SSE `id`
must agree with the cursor if present. Native message/server IDs remain strings.

| Event | Old handling | v3.2.1 contract | Change made |
| --- | --- | --- | --- |
| `message.committed` | For `origin=live`, `direction=incoming`, GET `messageId`, verify `threadId` and incoming direction; only text produces a message, other types produce explicit unsupported notice | Data still contains `messageId/threadId/origin/direction`; streaming voice can commit up to 90 seconds late with no available media | **C**: group sender gets saved card/nickname fallback; voice handling already needs no media and remains exactly the same unsupported notice. Tests use a 90-second source timestamp gap, not wall-clock waits. |
| `message.updated` | No output; generic cursor commit and ACK | May follow voice commit, or update other saved message content | N: explicitly document and test existing cursor-only behavior before/after restart and after delivery. Updates never re-enqueue. `get_msg`/native message lookups always GET latest upstream state, with no local message projection cache or second message database. |
| SSE `event: error` | Parse `error.code`; cursor-expired is fatal | `{"error":{"code":"event_cursor_expired"}}`, often no id; stream closes | N: halt intake and report unhealthy, preserving cursor/outbox; HTTP and in-stream gap tests retained. |
| All other/unknown kinds (including send/job/operation/catalog updates) | Ignore for OneBot output, advance cursor; parser previously required object data | `NativeEvent.data` is arbitrary JSON; ignored future kinds need not have object payloads | **C**: tolerate arbitrary data for unknown kinds, while known message-event data stays validated; never treat future event kinds as an intake error. |

## Packaging and reliability boundaries

- Both Docker revision labels and build script verification now pin the full
  v3.2.1 commit. Source/package layout (`packages/native-client-rust`, package
  `wx-native`, binary `wx`) and `serve --server-config` TOML fields remain valid.
- v3.2.1 enables native Opus by default, requiring **CMake** at build time; add
  it to Dockerfile.native, consistent with upstream `deploy/native/Dockerfile`.
  Include calls/Opus/OPUSIC/sys-voice notices alongside existing notices.
- Streaming voice does not set a message-arrival deadline in the gateway.
  The SSE idle timer only times network silence, and upstream keeps SSE alive
  every 15 seconds during the voice deferral window. No SILK assumption or
  transcoding is added; media send/download remains unsupported by OneBot here.
- Known `queued/submitting/running` sends may run through the daemon's roughly
  15-minute large-file/original-video retry window, but the action waits only
  until sendTimeoutMs. Every nonterminal state, including accepted awaiting
  projection, returns `{status:"async",retcode:1,data:{message_id:null,
  idempotency_key,state,wechat:{pending:true}}}` at that deadline with no error
  fields; the record stays inflight. Poll delays and pending read requests are
  bounded by the same local budget, so slow reads cannot extend settlement.
  Status queries for existing records return ok/0 with the current durable state
  and nullable message_id, including failed and needs_review states.
  Retcode 1503 retains its existing service-unavailable meaning. Failed upstream
  status reads or lost POST responses remain genuine uncertainty (1504 for send
  actions); an intentionally aborted poll at the local deadline stays pending.
  Text success still requires the exact outgoing text projection. Unsupported
  outbound file/video segments still fail before any POST.
- The Store schema and panel/config schemas are unchanged. The durable event
  cursor records processed updates; latest media/message data remains owned by
  the daemon. The prototype's ACK/outbox and send-intent transactions remain.

## Test changes and design discrepancies

Added tests (titles as reported by Node):

- Streaming: `late streaming voice commits once without media and updates persist across restart without a second push`;
  `text updates do not push twice and get_msg reads the latest upstream version`.
- Format: `voice encoded as OPUS_RAW, AMR or SILK retains the same unsupported notice and never fetches media`.
- Errors: `v3.2.1 media errors classify queue backoff, cancellation and nonretryable conflict without transport retries`.
- Cards: `group sender card uses nickname when roomDisplayName is empty or missing and degrades for unknown members`.
- Login: `every new login attempt uses a fresh key while same-attempt retries stay idempotent`;
  existing replacement and lost-response tests now also assert key uniqueness/reuse.
- Sends: `{send_private_msg,send_group_msg,send_msg} returns async at the deadline for {queued,submitting,running,accepted} and status queries succeed` (12 cases);
  `a slow status poll cannot hold a pending action past its local wait budget`;
  `an accepted send with a slow projection read returns async at its deadline without needs_review`;
  `pending sends use HTTP 200 and preserve WebSocket echo with the standard async result`;
  `{large-file,original-quality-video} upload returns async at the deadline then status reports {failed,needs_review,cancelled} without resending` (six cases);
  `send status reads prepared records successfully and records failed upstream reads as needs_review`;
  `v3.2.1 send lookup accepts MediaJob thread identity and polls jobs without coercing native IDs`.
- Forward compatibility: `unknown SSE kinds pass through future payload shapes without interrupting intake`.

No existing test was deleted. The pagination test now expects `relation=all`
on every contacts page; the mention fixture/assertion now uses NativeMentions
instead of an array. The SSE byte-split test now uses the real committed kind
and createdAt field; its UTF-8/framing/duplicate/large-cursor assertions remain.
The existing accepted-without-projection test now expects async/1 and an inflight
record instead of a failed result: upstream acceptance is known even while
OneBot cannot yet return a stable mapped message ID. Its eventual projection
recovery and no-resend assertions remain. Status-query assertions now check ok/0
and state for pending, accepted, needs_review, failure and conflict; same-key
send requests still preserve terminal conflicts and genuine uncertainty.

Differences beyond the design's v3.2.1 impact table: saved-friend default filtering,
the send lookup's intent/job union, CMake and bundled notices, and the absence of
SSE definitions in AsyncAPI. The design's broad claim that HTTP/SSE interfaces
did not change is insufficient when upgrading from the prototype's much older
baseline. NativeMessage.media being always empty also means it must never be
used to infer that a voice attachment has failed. The current prototype's login
config still exposes its older supported timeout subset (30–900 seconds, default
180); upstream accepts 10–900/default 300. Changing the shared config schema or
the media/transcoding feature set belongs to the coordinator/later tasks.
The design's seven-day login-key expiry is a simplification: upstream
`wechat-store/src/retention.rs` explicitly retains keys while their login is active.

## Validation

- Initial upgrade `npm ci && npm run check && npm test` in server: **174 tests passed,
  0 failed, 0 skipped** (baseline: 159 passed). Installation used cached npm
  packages with offline mode to honor the no-external-network requirement.
- Review follow-up `npm run check && npm test` in server: **189 tests passed,
  0 failed, 0 skipped**, including async deadlines, slow reads, transport results
  and successful status queries. No dependencies changed.
- `node scripts/runtime-smoke.js`: passed synthetic HTTP send, SSE-to-OneBot
  WebSocket delivery and graceful shutdown.
- The same check/tests/runtime smoke passed in a cached local Node 24 runtime
  container after the review follow-up: **189 passed**, `--network none`, read-only source mount, read-only
  root filesystem, no capabilities and a private temporary filesystem. The
  container entrypoint was overridden to run tests only. This validates the
  current gateway source, not the cached image's bundled native revision.
- In web, the initial upgrade's offline `npm ci`, `tsc --noEmit` and `vite build` passed. No web source
  or package manifests changed. Vite reported its existing large-chunk warning.
- `git diff --check` and `bash -n scripts/build-native.sh` passed.
- **Not run:** native compilation/new image packaging or real bundled-daemon
  startup, login, send, live-account or phone acceptance. The task forbids
  building/running the upstream reference; Docker source/license paths and build
  dependencies above were checked against tagged Git objects only.
