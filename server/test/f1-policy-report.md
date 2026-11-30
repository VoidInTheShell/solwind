# F1 endpoint policy wiring

Baseline: merged local dev before edits (already up to date at 4864275). No shared contracts, runtime files, panel server, or web files changed. No daemon login, real upstream connection, or real messages used.

## Changes and evidence

`f1-policy.test.ts` has 13 named regression tests covering every assigned audit row:

| Row | Result |
| --- | --- |
| A3 | Converter reads conversation forward overrides; off prevents message/recall push, on bypasses group mode, conversation type and private/official/system conversation filters. Sender blocklist, self reporting and at-self rules remain effective. Default follows endpoint settings. |
| A4 | Atomic token buckets per endpoint/conversation, endpoint global and instance; burst capacity, replenishment, disabled limits, endpoint/target isolation, hot limit changes, queue and reject tested. Each native message part consumes one token from each enabled budget. Accepted/active duplicate keys consume no new tokens and never resubmit. |
| A5 | Replied-only sends require recent conversation_settings.last_inbound_at; unknown/expired windows return 1403 with explanation. Any still requires mapped targets. |
| A6 | Config list boundary strips # comments and trims; allow/block lists, user deny list, action deny/extraAllow and file URI directories tested through save/reload. |
| A8 | Panel identity bypasses endpoint action gates, deny list and reply-only scope; recall/group mutation/friend approval tested. Upstream scope refusal still returns 1403. |
| A9 | Global groupAdmin false refuses endpoint and panel group mutations, and removes them from capabilities. No global friend-request switch exists in GatewayConfig. |
| B8 | Filtered live/catchup/local_send message delivery is recorded inside intake transaction before ACK, with no outbox entry; replay does not duplicate it. |
| C | Supported file URL actions and can_send_record now have canonical debug catalog names used by runtime logging. |

## Approved integration seams

Coordinator reply msg_e871249dc1ca approved both seams:

- Dispatcher and converter use `StorePort & Pick<PanelStorePort, 'conversations'>`; shared StorePort remains untouched and memory fakes provide the existing read model.
- Dispatcher accepts optional `config?: () => GatewayConfig`; coordinator must pass `config: () => effective` in runtime composition. Until that merge wiring is added, global groupAdmin and instance-wide limiting retain previous behavior. The callback reads hot effective configuration, including replacement endpoint objects for queued sends.

## Queue and deadline interpretation

Queue uses existing durable prepared intents; no extra send state. The caller's original sendTimeoutMs bounds its response: while waiting it receives failed/1504 with SendPendingData state inflight and explicit rate-limit queue wording. Background work continues waiting, then submits once with a fresh native processing budget; status lookup maps prepared to inflight without querying an unsubmitted native send. A caller retry with the same key joins the same work. Queue-to-reject hot changes fail the queued intent with rate_limit_exceeded and 1403.

This places queue-mode rate acquisition after beginSend, intentionally persisting pending work before returning a pending response; reject-mode checks occur before beginSend. The audit suggested acquisition before beginSend, but that would leave pending queue calls without a durable intent/status record. Queue continuation after timeout and this placement are implementation interpretations to review; all existing uncertain-send behavior and no-resubmit semantics are preserved. Prepared queue work survives in storage but automatic restart resumption is outside this change; invoking the same key resumes it using the existing prepared-send path.

## Validation

- Node v24.22.3.
- `cd server && npm ci && npm run typecheck && npm run check && npm test`: passed; config parity 146/146 keys, tree 146, observables 42/42, mismatches 0; syntax/whitespace passed; 215 tests, 215 pass, 0 fail.
- `cd server && node --test --test-isolation=none --test-reporter=spec test/f1-policy.test.ts`: 13 tests, 13 pass, 0 fail.
- `cd web && npm ci && npx tsc --noEmit && npx vite build`: passed; Vite transformed 1823 modules. No web source changes. Existing npm audit high-severity advisory and bundle-size warning remain.
- Isolated container smoke ran with noninteractive sudo because direct Docker socket access was denied; container uses --network none and fake-agent-wechat. Final source: 215 tests, 215 pass, 0 fail; Solwind process startup/restart smoke passed (fake-agent-wechat CLI).
- Initial full run found a media multipart test exhausting its newly complete fake policy's burst; generic unit-test fake now explicitly disables limits, while F1 tests configure them. Final full suite passes.
- Initial sandbox-only socket tests/esbuild were blocked by sandbox permissions; rerunning outside the sandbox passed.

Implementation commits:

- 8442e34 fix(policy): apply conversation overrides and record filtered deliveries
- c6aca27 fix(actions): enforce outbound budgets and reply windows

Report commit follows. No push or merge into dev/main performed.
