# F2 runtime wiring audit

Baseline: worker branch merged `dev` (already current), including A1/A12 fixes.
No real daemon, account login or real messaging was used; all integration tests use fake servers.

## Changes and regression evidence

All audit regressions are in `runtime-f2.test.ts` (14 tests).

| Audit | Implemented and tested |
| --- | --- |
| A2 | Previously authenticated accounts become `signed_out` with reason/time/step; reconnecting and disconnected sessions follow account state; disconnection timestamps follow observed transitions. Supervisor inspection supplies stopped/restarting states and unavailable accounts become unknown. Restart refreshes native identity after readiness. |
| A7 | Endpoint listeners fail independently; apply errors carry endpoint ID and error code. Other endpoints still receive events and upstream ACK advances. Delivery reconciliation no longer determines native stream/daemon health. |
| A10 | Omitted login strategy follows configuration; explicit strategy wins. Coordinator authorized the small `panel/client.ts` change. |
| A11 | `gateway.autoStart=false` pauses inbound fanout, pending delivery drains and endpoint mutation actions; login, intake/ACK, inspection and meta events remain available. Enabling resumes future messages and existing pending deliveries. Logging honors configured threshold and ring capacity on apply, including the external runtime log callback. |
| A13 | Hot apply reschedules the status timer and updates the native transport timeout. Tests observe new polling and timeout on the composed native client, plus a direct slow fake-server timeout test. |
| A14 | Deployment data root owns resolved storage/database/native paths; a stale persisted storage override cannot move the managed native directory. Coordinator agreed to make storage.dataDir read-only in the shared schema. |
| A15 | Default bootstrap path matches the auth owner's actual path: `<data>/panel/manager/bootstrap-token`. Coordinator agreed to make the key read-only; custom paths are intentionally not implemented. The version/about regression bootstraps using the token at this actual default path. |
| B1 | Online transitions emit enable/disable to WS and HTTP POST endpoints; existing WS connect lifecycle remains per connection. Heartbeat online requires authentication and an online/connected account, including HTTP POST heartbeats. Meta delivery does not block intake/ACK and is not retried. |
| B3 | API-only WS and HTTP listeners with WebSocket disabled are excluded from intake event fanout, so they never build undeliverable outboxes. |
| B9 | Purges old endpoint_log and terminal deliveries using postAttemptRetentionDays, preserving pending deliveries; runs once after one second and then daily. Regression observes startup cleanup and preserved pending delivery. |
| B10 | Automatic media URL uses actual panel port and a concrete host. Wildcard bind uses the first non-internal IPv4 interface, falling back to loopback; configured publicBaseUrl wins. Backends across container/NAT boundaries must configure publicBaseUrl with the address they can reach; automatic interface selection cannot establish external routability. |
| C | Composed get_version_info and authenticated /api/about both use server/package.json, maintained by the release version script. |

## Validation and limits

- Server: `npm ci && npm run typecheck && npm run check && npm test` executed; typecheck reports config parity 146/146, observables 42/42, mismatches 0; syntax/whitespace checks passed.
- Web (no source changes): `npm ci && npx tsc --noEmit && npx vite build` passed; Vite reports the existing large-chunk warning.
- One full run had 215/216 passing: existing `panel-c5.test.ts` avatar test expected `avatar_unavailable` while the refresh was still `avatar_refreshing`. All 14 F2 tests passed in that run. Isolated panel-c5 rerun passed 4/4; full rerun passed 216/216 (fail 0, skipped 0).
- `npm run test:container` was attempted outside the sandbox and could not access the Docker socket (`permission denied`); isolated container validation remains unverified.
- Shared contract/schema files are unchanged here; read-only schema edits for A14/A15 belong to the coordinator. No private alternate contract was introduced.
- The audit also mentions scheduled debug-upload cleanup under B9; the dispatched F2 scope specifically requests endpoint_log/deliveries retention. Debug-upload cleanup remains with its panel owner and is not changed here.
- Automatic media URL selection provides a valid local destination, not proof that a separately networked backend can route to it. Configure a public URL for those deployments.
