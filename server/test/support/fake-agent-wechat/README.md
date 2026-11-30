# Fake agent-wechat v3.2.1

Loopback HTTP/SSE upstream for solwind tests and local panel development. Runs with
Node 24 native type stripping, built-ins only, and no WeChat account or external
network access. All state is in memory; closing the server discards it.

## Start and test

From the repository root:

```sh
node server/test/support/fake-agent-wechat/cli.ts --port 6174 --scenario basic-private-and-group --token fixture-dev-token
cd server
node --test test/fake-agent-wechat.test.ts
```

The CLI prints URL, account ID (`fixture-account`) and token. Omit `--token` to
generate one, use `--port 0` for a random port, and stop with Ctrl-C. `--scenario`
accepts a bundled name, a JSON path or a JSONL path. Point the gateway's upstream
URL, account and token at these printed values. The CLI starts only the fake;
start the gateway/panel through their normal development commands.

```sh
curl -H 'Authorization: Bearer fixture-dev-token' http://127.0.0.1:6174/v1/accounts/fixture-account
curl -N -H 'Authorization: Bearer fixture-dev-token' 'http://127.0.0.1:6174/v1/accounts/fixture-account/events/stream?after=0'
```

## In-process control

```ts
import { createFakeAgentWechat, loadScenario, replayScenario } from './index.ts';

const fake = await createFakeAgentWechat({ eventLogLimit: 10_000 });
try {
  const scenario = await loadScenario(new URL('./scenarios/basic-private-and-group.json', import.meta.url));
  const replay = replayScenario(fake, scenario);
  await replay.done;
  fake.control.commitMessage({ id: 'fixture-extra', body: 'Fixture text' });
  fake.control.delayMessage({ id: 'fixture-voice', type: 34, body: null }, {
    commitMs: 25, updateMs: 75, patch: { body: 'Fixture transcription' },
  });
  fake.control.emit('future.event', { fixture: true });
  // After POST /sends: inspect fake.requests, then drive its returned ID.
  // fake.control.driveSend(send.id, 'submitting');
  // fake.control.driveSend(send.id, 'accepted', { serverId: '18446744073709551001' });
} finally {
  await fake.close();
}
```

`createFakeAgentWechat(options)` resolves after listening on **127.0.0.1**. It
returns `{ url, accountId, token, close, control, requests, routes }`. Options:

| Option | Default | Purpose |
| --- | --- | --- |
| `port` | `0` | Random or selected loopback port |
| `accountId` | `fixture-account` | One account per fake |
| `selfId` | `wxid_fixture_self` | Own username |
| `token` | Random | Default all-scope token |
| `tokens` | Default token with all scopes | Map token to scope array, or `{ scopes, accounts }`; accounts defaults to `['*']` |
| `eventLogLimit` | `10000` | Maximum retained events |
| `loginExpiryMs` | Request `timeoutSeconds`, default 300 s | Test clock override for login expiry |

`tokens` replaces the default grant map; when supplying it, choose an existing
key as `token` if you want the returned `token` to be usable. Scopes are `read`,
`send`, `media`, `admin`, and upstream's separate `login`. Quote sends additionally
require `read`. Missing/unknown tokens return `401 unauthorized`; missing scope or
account grant returns `403 forbidden`. Tokens and cookies are excluded from the
request headers; credential-named query parameters are omitted too.

Control methods:

| Method | Effect |
| --- | --- |
| `seed({ contacts, groups, members, messages, contactRequests, media })` | Merge synthetic fixtures by ID; members is a room-ID-to-array map; schema validation happens at this boundary |
| `seedMedia({ id, messageId, kind, variant, state, bytes, encoding, ... })` | Seed attachment metadata and bytes; bytes is a string, default encoding `utf8`, or specify `base64` |
| `emit(kind, data)` | Append any event, returning its assigned string cursor |
| `commitMessage(message, origin = 'live')` | Save message then emit `message.committed` with `origin` and `direction` |
| `updateMessage(id, patch)` | Save changed message/version then emit `message.updated` |
| `delayMessage(message, { commitMs, updateMs, patch, origin })` | Delay commit; optional later update, both delays relative to call time |
| `driveSend(id, state, patch)` | Advance text/share intent or media send job; media submitting uses job state `running`, phase `submitting` |
| `driveJob(id, state, patch)` | Advance job; download `available` exposes bytes and emits `media.ready`; terminal media sends emit `send.updated` too |
| `driveOperation(id, state, result)` | Advance operation; `succeeded` applies queued group/contact/recall effects and login connection state |
| `setConnection(connection, authenticated?)` | Change account and emit connection/update events |
| `patchAccount(patch)` | Patch account resource fields (e.g. `contactSyncReady`) and emit `account.updated` |
| `fault({ method?, path?, times?, latencyMs?, status?, code?, body?, disconnect?, sendState? })` | Queue request fault or canned response; first matching fault wins; default once; path supports `*` and account-relative paths |
| `clearFaults()` | Remove queued request faults |
| `expireCursor()` | Force a cursor gap, consuming a sequence number; older HTTP cursors get 410 and active SSE streams get an error frame and close |
| `disconnectSse()` | End current streams, preserving resumable event history |
| `snapshot()` | Detached state, events, ACKs and stream count for assertions |

`requests` includes every method/path/query/sanitized-headers/body and an
`unknownRoute` flag, including rejected requests. Multipart body bytes are recorded
as `{ base64, byteLength }`. Inspect it only in tests: bodies may contain fixture
message text. No request bodies or real credentials are printed by the server.

## Wire behavior

- All account routes use `/v1/accounts/{a}`. Account alias is also accepted.
- Text sends have `{ threadId, text, mentions?, quote? }` (no `kind: 'text'`).
  Mention positions use upstream's UTF-16 `{ start, end, index }`; quote IDs stay
  strings. Share uses `{ kind: 'share', threadId, title, url, ... }`.
- `POST /sends` needs `Idempotency-Key` and returns 202. Same canonical JSON body
  and key return the same live intent/job; changed body gives
  `409 {"error":{"code":"idempotency_conflict"}}`. Object property order does
  not matter. Login keys are optional; group/contact/recall keys are required.
- Uploads accept a single multipart `file` field and return 201 with a source
  ID, SHA-256, byte length, MIME and name. Media sends return `MediaJob`;
  text/share return `NativeSendIntent`. Nothing is delivered automatically.
- Poll sends/jobs/operations or inspect events. Control drives
  `queued → submitting → accepted | failed | needs_review` for text/share;
  media jobs use `queued → running` plus `phase: submitting`. Acceptance and
  message projection are independent; explicitly commit an outgoing message when
  testing projection delays.
- JSON `/events` and `/event-log` pages have `{ items, nextCursor }`.
  SSE also works through these paths with `Accept: text/event-stream`.
  `newest=true` returns recent JSON events in ascending order, but subscribes
  only to future SSE events. `after` outranks `Last-Event-ID`, which outranks
  `newest`; `after` and `newest` together are invalid.
- Before the oldest retained event minus one, HTTP returns
  `410 {"error":{"code":"event_cursor_expired"}}`. A gap during streaming sends
  `event: error` with that same JSON then closes. ACK records consumer progress
  and returns `messageReadStateChanged: false`; it never trims the event log.
- Login starts at `awaiting_scan`, with synthetic PNG QR bytes. Control can
  advance through `awaiting_approval`, succeed, cancel, or let the attempt expire.
- Message recall accepts only matching string `serverId` on an outgoing message
  owned by self; success updates the message and emits `message.recalled`.
- Media starts pending, returns a 202 download job, then becomes downloadable
  when control drives the job to `available`. Pending/expired content responds
  409/410. Request faults supply 503 `media_queue_full` and other error cases.
  Voice normal is a real silent PCM WAV; encoded is explicitly **not SILK**.

## Scenario format

```json
{
  "name": "fixture-example",
  "seed": { "contacts": [{ "id": "wxid_fixture_peer" }] },
  "faults": [{ "method": "GET", "path": "/contacts", "status": 503, "code": "operation_failed" }],
  "timeline": [
    { "atMs": 10, "action": "commit", "message": { "id": "fixture-message", "body": "Fixture text" } },
    { "atMs": 30, "action": "update", "id": "fixture-message", "patch": { "body": "Fixture update" } },
    { "atMs": 50, "action": "disconnectSse" }
  ]
}
```

JSONL uses one header object (`name`, `seed`, `faults`) then one timed action per
line. Timed actions: `seed`, `emit` (`kind`, `data`), `commit` (`message`, `origin`),
`update` (`id`, `patch`), `send`/`job`/`operation` (`id`, `state`, `patch`),
`connection` (`connection`, `authenticated`), `fault` (`fault`), `expireCursor`,
`disconnectSse`. `operation.patch` is its result value. `atMs` is relative to
replay start; equal timestamps preserve file order. `replayScenario(fake, scenario,
{ speed: 1 })` returns `{ done, cancel }`; errors reject `done`, cancellation
resolves it, and fake close cancels replay timers.

Bundled scenarios:

- `basic-private-and-group`: contacts, group, empty member card, friend request,
  private text, group mention, quote reply, and a huge string server ID.
- `media-and-voice`: image/file/video assets, late voice commit followed by an
  update; normal WAV and visibly synthetic encoded voice.
- `faults`: cursor expiry, 503/410/409, next send becomes `needs_review`, SSE ends.
  Canned success bodies can also be supplied through fault `body`.

## Route coverage

**54 method/path pairs.** Every implemented route is exercised by the direct
self-test with the vendored OpenAPI response or SDK schema. Upstream leaves some
HTTP responses untyped (`{}`); tests validate their source-confirmed envelopes
and individual typed resources instead. Vendored AsyncAPI 3.2.1 describes calls
WebSockets; journal SSE has the HTTP `NativeEvent` schema and source-defined
payloads. Snapshots are copied verbatim from tag `v3.2.1`, commit `80704492`, with
its MIT license; see [upstream snapshot](upstream-v3.2.1/README.md).

Except status/accounts, paths below are relative to `/v1/accounts/{a}`:

| Methods | Paths | Count |
| --- | --- | ---: |
| GET | `/v1/status`, `/v1/accounts`, account root, `/capabilities` | 4 |
| POST | `/login-attempts`, `/login-attempts/{id}/cancel`, `/connect`, `/disconnect`, `/logout` | 5 |
| GET, DELETE | `/login-attempts/{id}`, `/operations/{id}` | 4 |
| GET | `/login-attempts/{id}/qr`, `/operations/{id}/qr` | 2 |
| GET | `/events`, `/event-log`, `/events/stream` | 3 |
| POST | `/consumers/{consumer}/ack` | 1 |
| GET | `/contacts`, `/contacts/{id}`, `/groups`, `/groups/{id}`, `/messages`, `/messages/{id}`, `/threads`, `/threads/{id}`, `/threads/{thread}/messages` | 9 |
| GET | `/groups/{room}/members`, `/groups/{id}/members/{username}` | 2 |
| GET | `/contact-requests`, `/contact-requests/{id}` | 2 |
| POST | `/contact-requests/{id}/accept`, `/groups`, `/groups/{id}/leave`, `/groups/{room}/members` | 4 |
| PATCH | `/groups/{id}` | 1 |
| PUT | `/groups/{id}/my-name` | 1 |
| DELETE | `/groups/{id}/announcement`, `/groups/{room}/members` | 2 |
| GET | `/group-mutations/by-idempotency-key` | 1 |
| POST | `/messages/{id}/recall`, `/sends`, `/sends/{id}/cancel`, `/uploads` | 4 |
| GET | `/sends/{id}`, `/sends/by-idempotency-key` | 2 |
| GET | `/messages/{id}/media`, `/media/{id}`, `/media/{id}/content`, `/jobs/{id}` | 4 |
| POST | `/messages/{id}/media-transfers`, `/jobs/{id}/cancel`, `/jobs/{id}/retry` | 3 |

All 13 capability rows in the design's gateway route table are covered (25
distinct method/path pairs when its group operations are expanded). The remaining
29 pairs support polling, JSON event pages, login QR handling, debugging and test
control of those paths. No gateway-table capability was skipped.

## Deliberate limits

This is an interface fake, not a native runtime simulator. It does not implement
real QR login, saved device trust, codecs/transcoding, WeChat permission discovery,
wire delivery, or persistent storage. QR PNG is an image fixture, not a scan token.
Image is a small PNG; video is a synthetic MP4 header, not a playable movie.
Media size/mention content/URL business policy is not comprehensively simulated;
request schema shapes are validated, and tests can inject exact upstream errors.
Catalog pagination uses decimal offsets, not upstream's immutable snapshot
cursors/tombstone cache. Login expiry models a terminal attempt; automatic QR
refresh is not simulated. `representation=preview` is not a separate asset.

Not implemented: calls, stickers, Moments, avatar lookup/refresh, token management,
account provisioning/removal/settings, profile recovery, search/discovery,
contact send/delete/privacy edits, notification/pinning/read-state, background
metadata sync/refresh, legacy auth aliases, image shortcut, media batch/writeback,
upload release, or completed-upload reuse. These lie outside the requested
gateway table (some are explicitly unmapped in the debug table). Unknown routes
return 404 with upstream error shape and `requests[].unknownRoute = true`.
