# P3 delivery report

Implemented group rename, leave, kick and own-card actions plus approve-only friend requests; upstream mutations require the endpoint policy switch and upstream admin scope. Operations submit once and poll within `requestTimeoutMs` (existing callers fall back to `sendTimeoutMs`); a pending or hung request returns failed/1504 with an explanation and never resubmits. Unsupported dissolve, prevent-rejoin and rejection options return explicit failure rather than claim their effects.

Friend-request intake reads the canonical resource, emits only incoming actionable requests, and encodes request ID plus inspected version in the flag. Approval forwards that version as `expectedVersion`, preserving upstream stale-request protection. Recall notices use the coordinator-added nonallocating `StorePort.findMessage`, including server-ID-only recalls; unknown messages are skipped, and missing operator evidence falls back to sender. `group.updated` emits no member notices. Catalog implementation flags and capability action filtering reflect P3 support.

## Validation

- `server`: `npm ci`, `npm run typecheck`, `npm run check`, `npm test` passed; **324 tests, 324 pass, 0 fail, 0 skipped**. Config parity: **146/146 keys, observables 42/42, mismatches 0**; syntax/whitespace checks passed.
- P3 adds **36 tests including subtests** using the fake HTTP upstream: all five actions test disabled policy, explicit deny, missing admin scope, succeeded/failed operations and pending deadlines; additional cases cover hung submit/poll requests, card ownership, unsupported semantics, capabilities, durable friend request intake/approval, stale versions, nonactionable/outgoing suppression, recall mapping/operator/filtering, unmapped skip and no fabricated member notices.
- `web`: `npm ci`, `npx tsc --noEmit`, `npx vite build` passed without source edits. Existing install/build notices: one high audit finding and bundle-size warning; dependencies were not changed.
- `npm run test:container` attempted but Docker API access failed with permission denied; the isolated container checks did not run. No real daemon, login or message was used.

## Contract and integration notes

- Coordinator approved and supplied `StorePort.findMessage` on dev (`a0b9106`), merged here without worker edits to shared contracts/store. Coordinator approved the request-timeout option and upstream 403-to-1403 enforcement because NativePort exposes no token-scope introspection.
- INT-1 must pass `upstream.requestTimeoutMs` into `DispatcherOptions.requestTimeoutMs`; runtime wiring remains coordinator-owned.
- Kept B1/B2 message/send behavior unchanged as requested. Existing converter still filters message.committed origins other than live, which conflicts with README sign-off section 9; this pre-existing behavior needs coordinator follow-up outside this P3 change.
- No other design deviations, shared-contract edits, web source edits, pushes or merges to main.

## Worker commits

- `9b73aeb` feat(onebot): add group administration and friend request handling
- Follow-up test/report commit: test(onebot): cover P3 actions and request notice flows
