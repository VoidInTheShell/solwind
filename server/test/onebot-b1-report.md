# B1 implementation evidence

New entry points are `TextEventConverter` in `src/inbound/converter.ts` and `OneBotDispatcher` in `src/actions/onebot.ts`. They use only the frozen NativePort and StorePort; the runtime remains on its prototype until coordinator integration. The predecessor had no commits and four uncommitted message files: these were reviewed and retained, with the invented segment/text/mention count limits removed. Dev was fast-forward merged before implementation.

## Action results

| Action | Result / errors |
| --- | --- |
| get_login_info | mapped self ID, nickname, native user extension; 1500 internal/read failure |
| get_status | account readiness; 1500 read failure |
| get_version_info | endpoint identity SolWind/SnowLuma/NapCat, fixed platform wechat |
| send_private_msg, send_group_msg, send_msg | 0 accepted + final message_id/all wechat_message_ids; 1400 invalid input, unknown_id, conflicting key or unsupported segment; 1403 disabled send/@all; 1503 account not ready/busy; 1504 pending/uncertain; 1500 native failure/internal error |
| get_msg | current upstream content in endpoint format; 1400 unknown_id; 1500 read failure |
| wechat_resolve_id | bidirectional mapping; 1400 unknown numeric ID; native resource read before allocating a native-side lookup |
| wechat_get_send_status | successful read of ledger/current upstream state; 1400/send_not_found unknown caller key |
| wechat_get_capabilities | CapabilityResult; B1 advertises text/at/reply and no media sending |
| set_group_ban, set_group_whole_ban, set_group_admin, send_group_forward_msg, send_private_forward_msg, send_poke, other unimplemented actions | 1404 unsupported_action |

Explicit endpoint action deny returns 1403. Echo is preserved, and native errors never expose upstream error messages. Unsupported segments are either rejected before sending anything or dropped with `dropped_segments` on the successful receipt. Each text run uses `<endpoint_id>:<caller_key>#0` (zero-based part indices); intent precedes POST and repeat keys never issue another POST. Missing keys use UUIDs: InvocationIdentity carries no connection identity, so this does not promise echo-based cross-retry idempotency.

## Extension wire agreed with coordinator

Canonical names match ActionMap and D1; no old-name aliases remain in actions.

- `wechat_resolve_id`: params `{kind:"user"|"group"|"message",id:number}` or `{kind:...,wechat_id:string}`; result `{kind,id,wechat_id,name?}`.
- `wechat_get_send_status`: params `{idempotency_key:string}`; result `{idempotency_key,state,needs_review,parts:[{key,state,native_send_id?,job_id?,message_id?,error_code?}]}`. State is accepted/failed/cancelled/inflight/needs_review; unknown state strings remain inflight. Endpoint identity selects the ledger namespace.
- `wechat_get_capabilities`: params `{}`; result `{platform:"wechat",actions:string[],segments:["text","at","reply"],unsupported_actions:string[],media:{image:false,record:false,video:false,file:false,upload_max_bytes:number,send_max_bytes:object}}`.
- Pending send: failed/1504, wording send_pending or send_uncertain, data `{message_id:null,idempotency_key,state:"inflight"|"needs_review",wechat_message_ids:number[]}`. Plain message instructs the client to query status and avoid resending.

## Integration boundaries and limitations

- Coordinator must instantiate the new ports; index/runtime/transport/contracts were not edited. B2 can extend the text planner to insert media parts. All B1 supported segments merge into one send, so stop-after-uncertainty is currently one part.
- Quote references contain only serverId in the actual contract. Preparation searches paginated native history for the real native message ID before conversion. Unresolved references are omitted rather than inventing native IDs; no new StorePort lookup was added. This can require multiple history reads, but message/contact/group/member themselves are fetched once per preparation.
- A completed asynchronous POST updates the persisted intent even after the caller timed out. After acknowledged pending state, status requests perform read-only reconciliation; coordinator may additionally route upstream send.updated through the public record method. No background perpetual poller is created.
- Rate limiting and replied_only conversation-window enforcement belong at the coordinator policy/runtime integration: StorePort has no delivery-query method for validating a reply window. B1 enforces mapped targets, action send/deny, unsupported-segment policy, and native inbound allow/block filtering.
- Pre-send mention lookup has the same bounded send budget. A lookup timeout returns 1500/native_read_timeout with an explicit no-send-submitted explanation, because no send intent or POST exists yet.
- Prototype uses canonical extension names and signed-off failed/1504 response semantics, while retaining its legacy storage/result shape for other actions. Prototype unknown numeric peer/message lookups now return 1400/unknown_id.

## Validation

- `npm ci`, `npm run typecheck`, `npm run check`: passed; config parity 146/146, observables 42/42, mismatches 0; syntax/whitespace passed.
- Direct B1 hand-port tests: 15 passed, 0 failed. Covers CQ escape/auto_escape, transaction separation, filtering/formats, native ID preservation, role/card fallback, self report, unsupported kinds, quotes, UTF-16 mention positions, persistent intent ordering, endpoint keys, duplicate/conflict handling, deadline/late completion/stale reads, pre-send timeout, status/capability/resolve wire, and permissions.
- Unmodified web `npm ci`, `npx tsc --noEmit`, `npx vite build`: passed (existing audit/chunk-size warnings).
- Isolated `npm run test:container`: attempted, blocked by permission denied connecting to the local Docker socket. No real daemon/login/send was run.
- Full-suite results are appended below after the final run. One earlier full run passed all 219 then-existing cases. Subsequent runs reproduced the pre-existing Store stale-lock race (owned + unsafe_path or two store_locked instead of owned + store_locked); no Store code or test was changed.

## Commits

- f6413b1 feat(onebot): convert inbound text mentions and quotes through contract ports
- 2d47b1b feat(onebot): dispatch text actions with durable bounded send semantics
- 92112ad fix(onebot): bound mention preparation and stabilize deadline regressions

Final supplemental invocation `npm test -- --test-concurrency=1`: tests 224, pass 224, fail 0, cancelled 0, skipped 0 (23.77 s). This is in addition to the exact `npm test` rerun recorded below.

Final exact `npm test`: tests 224, pass 224, fail 0, cancelled 0, skipped 0 (23.27 s). Working tree was clean except this report before its documentation commit.

## Review follow-up

Merged current dev (A1/D1/C1) in 065172d before the review fixes. Reply planning now logs and omits unavailable/cross-thread/unconfirmed quotes; only the first reply is considered. Private-chat mentions and unmapped mention users render as text; mixing @all with individuals keeps only @all in the native mention list and renders individual names as text regardless of segment order. Empty messages still return 1400, disallowed group @all returns 1403, unknown numeric send targets remain 1400/unknown_id, and unsupported-segment handling is unchanged. Unknown `wechat_get_send_status` keys now return 1400/send_not_found.

New tests exercise every fallback, stable quote log codes, duplicate replies, both mixed-mention orders, UTF-16 positions, preserved empty-message/@all refusals, and the action error-code distinction. B1 hand-port tests: 18 passed, 0 failed; npm ci/typecheck/check passed with config parity 146/146 and observables 42/42.

Three successive exact `npm test` runs after the merge: each reported tests 260, pass 260, fail 0, cancelled 0, skipped 0 (21.05 s / 21.14 s / 21.38 s). Both `simultaneous stale-lock recoverers never both acquire ownership` and `contract simultaneous stale-lock recoverers yield exactly one owner` passed in all three runs: no stale-lock flake observed after merging A1's fix.
