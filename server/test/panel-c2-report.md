# C2 backend evidence

Implemented all seven deferred panel routes in the merged panel and composed runtime, using fake upstreams only. No web, Docker/CI, config schema, panel DTO or schema.sql changes.

## Routes

| Route | Evidence |
| --- | --- |
| GET /api/messages | Composed inbound fanout exposes message and both endpoint delivery ledgers; query filters, bounded ring, body exclusion and outbound toggle tested |
| GET /api/messages/:id | Refreshes body/recall from upstream when available; returns retained OneBot outbox payload; body-disabled detail returns null payload; missing record returns 404 |
| GET /api/sends | Groups multipart intent rows before pagination; endpoint/state/search filters; unresolved sends first by default |
| GET /api/sends/:id | Existing read-only action reconciliation, including uncertain 1504 |
| POST /api/sends/:id/reconcile | Same read-only reconciliation; no submission |
| POST /api/sends/:id/review | Validates resolution, writes existing send_reviews, preserves original intent, removes reviewed entries from overview attention/count; no resend |
| POST /api/sends/:id/cancel | Runtime delegates to NativePort.cancelSend or cancelJob; queued send cancellation and upstream 409 refusal tested |

## Added PanelStorePort signatures

```ts
configurePanelMessages(policy: GatewayConfig['messageLog']): void;
recordPanelMessage(accountId: string, message: Message, maxEntries: number): void;
panelMessages(accountId: string): Message[];
panelMessage(accountId: string, native: string): Message | undefined;
panelMessageEvent(accountId: string, native: string, endpointId?: string): OneBotEvent | null;
```

These are exclusively panel-message operations. configurePanelMessages applies retention/privacy policy to the disposable projection on startup and hot config changes. persist=false uses a bounded process-local message map and clears previously persisted projections; includeBody=false removes stored body/link/location/quote/forward content. Existing process-local runtime logs are unchanged.

## Validation

- Node v24.22.3.
- `cd server && npm ci && npm run typecheck && npm run check && npm test`: PASS, 185 tests, 185 passed, 0 failed. Config parity 146/146, observables 42/42, mismatches 0; syntax and whitespace checks passed.
- `cd web && npm ci && npx tsc --noEmit && npx vite build`: PASS, 1821 modules transformed. Existing npm audit/chunk-size notices were not changed in this backend task.
- `git diff --check`: PASS.
- Initial sandbox test invocation could not bind loopback; successful test runs used approved execution outside the sandbox. All services were fakes.
- Isolated container validation NOT RUN: uniquely tagged test-image build was attempted but the Docker daemon refused access to its local Unix socket before building. No shared image tags were written and no Docker/CI files were changed.

## Decisions and remaining limits

- No changes outside the authorized contracts. Manual review is exposed in Send.detail while its state remains the factual intent state; reviewed unknown outcomes no longer feed the attention list/count. Original failure detail remains alongside the manual resolution.
- The detail DTO has one OneBot event, so it returns the first retained payload, optionally selected by endpoint. Once outbox retention removes payload, detail returns null rather than reconstructing an event.
- Message projections are best-effort and disposable; a projection write failure logs a code and does not block native ACK. Native event conversion remains the authoritative intake path.
- Runtime cancellation selects cancelJob when the intent has a native job ID; the new integration test exercises cancelSend success/refusal, not a separate media-job cancellation fixture.
- Container acceptance remains for the coordinator/P4 environment with Docker socket access. No real daemon, login or message operation was performed.

## Commits

- `f06bac3` feat(panel): add message projections and send record routes
- The following test/evidence commit contains this report, route tests and composition assertions.
