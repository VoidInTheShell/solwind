# F3 report — panel gaps from the wiring audit

Branch `VoidInTheShell/f3-panel` (merged `dev` @ `4864275` first; already up to date).

## Commits

- `2e0405f` panel: endpoint connection states, debug send tracking, activity payloads, log sources
- `756c4a8` transport: report connect/close/auth-failure codes; endpoints show auth_failed
- `a3297e6` web: outbox-drop alert, live debug send tracking, unknown states, working preferences
- (this report)

## What changed

| Item | Change |
| --- | --- |
| A15 | Login page says `panel/manager/bootstrap-token`. `docs/deploy.md` already had the right compose command (`/data/panel/manager/bootstrap-token`), so it is unchanged. |
| B2 | `panel/runtime-observer.ts` `EndpointObserver`. It reads states from the delivery's `inspect()`: wsClient `connecting → connected → reconnecting`; servers `listening` / `connected`; httpPost `running`, then `connected` / `reconnecting` from the last POST outcome; `auth_failed` after a 401 (inbound HTTP, WS upgrade, or reverse handshake 401/403) until a client connects; `error` if delivery did not start. Each change writes a `conn` endpoint log. Repeated identical transport codes are logged once. Transport events push the endpoint DTO on the state stream right away; the poll tick also observes. |
| B4 | The overview shows a warning per endpoint: "X 的队列已满，累计丢弃 N 条最旧的事件". |
| B5 | `/api/debug/invoke` gives tracked send actions (`tracksSend`) a `debug-<uuid>` key when none is given, as the catalog already says (this also fixes audit C8). It returns `sendStages` (`submitting` → current state) and follows unsettled sends. On upstream `send.updated` / `job.updated` it re-reads them and pushes `send-status`. The web side also generates the key; `SendTracker` shows the real stages and appends pushed updates. The mock timer animation is gone. |
| B6 | Activity payloads. Upstream rows: `{kind, cursor, data}`. Delivery rows: label is the OneBot type (`message.group`), payload `{outcome, event}`. Action rows: `{params, status, retcode, wording, data}`. Everything goes through `sanitize()`: keys matching token/secret/password/authorization/cookie/signature/qr are always dropped. Content keys (text, body, raw_message, message, url, file, nickname…) are dropped unless `messageLog.includeBody`, and segment arrays keep only `type`. Depth is capped at 6, arrays at 20 items, strings at 500 chars. Payloads are built only while a debug stream is connected. |
| B7 | `log(text, level, source)`. `panel-debug` for every debug invocation (`debug invoke <action> as <panel\|endpoint id>: retcode N (wording)`). `endpoint` for endpoint action calls, non-accepted deliveries, connection changes and transport errors, with the endpoint id in the text. `native` for the daemon supervisor. `manager` for start/purge. The per-call `action_call_*` / `endpoint_delivery_accepted` pipeline lines are gone. |
| C3 | `scopes: []` and `retainedFrom: ''` mean unknown: agent-wechat reports neither the token's scopes nor the oldest retained cursor, and `requiredScopes` is what we need, not what we hold. The client page shows "未知"; the overview says agent-wechat doesn't report the cursor. The media-cache row is hidden when `mediaCacheLimitMB` is 0 (solwind keeps no media cache). `dbMB` is rounded to 0.1. |
| C6 | `web/src/lib/preferences.ts`. Display mode now persists in `solwind.theme` (the key `index.html` reads); the settings page and the top-bar toggle share it. |

### Preferences audit (23 keys in the schema, not 31)

Wired (6):
- `appearance.mode`: persists.
- `appearance.timeFormat`: 12h shows "上午/下午 h:mm:ss" in `fmtTime`.
- `layout.defaultRoute`: landing page when the hash is empty (`wechat` → client, `settings` → system).
- `logs.levels`: initial level filter.
- `logs.autoScrollWrap`: initial follow + wrap.
- `messageLog.autoRefresh`: already wired.

Hidden from the settings page (17), not implemented:
- `pollIntervalSeconds`: the panel uses SSE and polls nothing.
- `appearance.accent`, `sidebarStyle`, `density`, `radius`, `scale`, `fonts`, `motion`, `highContrast`, `background`: restyling, frozen design.
- `layout.overviewWidgets`, `layout.navItems`: their enum names don't match the pages.
- `messageLog.filter.conversationTypes`, `messageTypes`, `eventTypes`, `direction`, `endpoint`: the messages page has no persisted default filters, and `MessageQuery` has no conversation-type filter.

`uncoveredKeys()` ignores the hidden preference keys. `defaultRoute` and `autoScrollWrap` are P3, so they sit in the form's collapsed "后续阶段的配置" group.

## Deviations, and where to look

- **Runtime (`runtime/solwind.ts`), hook points only:**
  - `log()` gained a source parameter.
  - The `EndpointObserver` instance and a single `endpointRuntime()`, used by the panel and the poll tick.
  - `log` passed to `startEndpointDelivery`.
  - Sanitised activity payloads.
  - `panel.sendEvent()` on `send.updated` / `job.updated`.
  - The `scopes` / `retainedFrom` / `dbMB` values.
- **Transport (coordinator-approved hook points):**
  - `contract-endpoint.ts` passes the existing `log` callback through.
  - `endpoints.ts` reports `transport_connected` and `transport_disconnected`.
  - `endpoints.ts` reports `transport_auth_failed` on the two inbound 401 paths, and on reverse-handshake 401/403, detected from the `ws` error message `Unexpected server response: 40x`.
  - F2 also edits these files, so expect small merge conflicts.
- **B4 is not done in the contract.** The coordinator approved adding `dropped: number` to `Endpoint.outbox` in `panel-api.ts`, but this session's permission check refused the edit to the shared contract. The overview reads the existing `endpoints[].outbox.dropped` observable from `GET /api/config` instead, re-read on every metrics update.
  - Follow-up for the coordinator: add `dropped` to `Endpoint.outbox`, fill it in `dto-mapper.toEndpointDto` from `store.outboxDropped(id)` (the runtime already has `endpointRuntime`), and switch `overview.tsx` to `e.outbox.dropped`.
- **Bounds I added (display only, not behaviour limits):**
  - The `sanitize` depth/array/string caps.
  - At most 50 debug sends followed at once (oldest dropped).
- **`auth_failed` on a server endpoint** is set by any rejected connection attempt (including a stray client with no token) and stays until a client connects. That's "last attempt rejected", not "the bot is misconfigured".
- **Notice deliveries** have no OneBot-event lookup without a store change (`store/**` isn't in my allowed files). Their activity rows keep label `delivery` and payload `{outcome}`.

## Evidence

```
server: npm ci; npm run typecheck → Config parity: 146/146 keys; tree 146; observables 42/42; mismatches = 0
        npm run check → Syntax and whitespace checks passed.
        npm test → tests 209, pass 209, fail 0   (7 new in test/panel-f3.test.ts)
web:    npm ci; npx tsc --noEmit → ok; npx vite build → ✓ built
```

New tests (`test/panel-f3.test.ts`, fake agent-wechat only):
- A debug send without a key gets `debug-<uuid>`, returns stages `[submitting, inflight]`, and gets `send-status accepted` after the fake drives the send. The `panel-debug` log has no body; `action_call_*` pipeline lines are gone.
- wsServer goes `listening ↔ connected`.
- Wrong token → `auth_failed`, with one `conn` log for two rejections, cleared by a good connection.
- Activity payloads with `includeBody=false` carry no message text or token, and the delivery label is `message.group`.
- Unit tests for `EndpointObserver`, `sanitize`, and `DebugSendTracker`.

Harness click-through: panel-dev, with the built `web/dist` driven in headless Chromium over CDP. New harness scenarios: `ep-connected`, `ep-listening`, `ep-reconnecting`, `ep-auth-failed`, `ep-error`, `dropped`, `send-accept`.
- The login page shows `panel/manager/bootstrap-token`.
- `ep-auth-failed`: the endpoint shows 鉴权失败 on the overview, top bar and endpoints page, and the overview has the alert "MaiBot 未连接，7 条事件在积压".
- `dropped`: the overview has "MaiBot 的队列已满，累计丢弃 N 条最旧的事件".
- B5 from the browser: invoke returned stages `submitting → inflight (progress 0.4)`; `send-accept` pushed `send-status accepted` for the `debug-…` key.
- Preferences: with 12h, default page `logs` and theme `dark` in storage, a reload lands on 运行日志, stays dark, and shows times like "上午 7:06:19". The settings page lists only the 6 wired preferences.
- The tracker's appended-stage rendering after a push was typechecked but not clicked in the GUI.
