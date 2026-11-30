# C3 panel backend gaps

Implemented on the worker branch; no frontend, store-schema, Docker or CI changes. No daemon login or real messaging occurred. Only fake upstream servers and contract-port fakes were used.

## Per-gap evidence

| Gap | Result | Covering test |
| --- | --- | --- |
| 1: message media / quote / forward / mentions / names | Media kind, state, advertised/checked size, filename and duration when supplied; converter-fetched contact/group/member names with nickname/ID fallback; embedded quote excerpt; readable forward summary; known mentions-self. URLs are minted on each API read, not persisted. | `panel-c2.test.ts`: “C3 media, embedded quote, forward, mentions and display-name projection degrade independently”; “C3 composed runtime trusts configured TLS origin and refreshes projection media links” |
| 1: recall projection | `message.recalled` updates kind/operator immediately, including when the subsequent upstream body lookup returns 410; subsequent updates preserve the known operator. | `panel-c2.test.ts`: “panel send routes reconcile uncertain 1504, review without resend, and defer cancellation to upstream” (operator and 410 assertions) |
| 2: sends | Native normalized request text truncated to 120 characters, or media kind; thread display names resolved for REST, overview needs-review and state stream. | Same send-route test (summary, thread name, truncation and media-kind assertions) |
| 3: cancel refusal | `error.message` carries the upstream ApiError message; `wording` and `code` remain stable. Native explanation is capped at 2048 characters and non-enumerable; Error.message remains safe for logs. | Same send-route test (409 original text/code, cap and non-serialization assertions) |
| 4: chats | Recent incoming projection count, last-message preview/time, saved group member count and known owner/admin/member role. Sync POST returns a bounded disposable gateway ID; GET reads both upstream operations and aggregates running/succeeded/failed with per-operation codes. | `panel-server.test.ts`: “C3 chat reads include recorded activity, previews, group metadata and both sync operations” |
| 5: detail endpoint query | Declares `{ endpoint?: string }` for `GET /api/messages/:id`. | Full server and web TypeScript compilation; existing endpoint-specific route read retained |
| 6: reverse proxy | Explicit `media.proxy.publicBaseUrl` supplies trusted panel origin, HTTPS Secure cookie and fresh domain media links. Automatic URLs keep using the actual bound listener. Deployment instructions document config, restart, Host preservation and SSE buffering. | `panel-c2.test.ts`: “C3 composed runtime trusts configured TLS origin and refreshes projection media links” (custom Host/Origin, Secure, link renewal, hostile Origin rejection); existing local listener tests |

## Verification

Executed with Node 24.22.3:

```sh
cd server && npm ci && npm run typecheck && npm run check && npm test
cd web && npm ci && npx tsc --noEmit && npx vite build
```

- Server: Config parity 146/146 keys; tree 146; observables 42/42; mismatches = 0. Syntax and whitespace checks passed. Tests 188, pass 188, fail 0, skipped 0.
- Unchanged web: TypeScript passed; Vite built successfully. Existing bundle-size warning and dependency audit warning remain; no dependency edits were made.
- `git diff --check` passed.
- `bash server/scripts/container-smoke.sh` attempted outside the sandbox but could not connect to the Docker socket (permission denied). Container smoke is NOT verified.
- The initial sandboxed test invocation could not run listener-dependent tests; the full successful command above ran with local-listener permissions.

## Authorized contract/boundary changes

Coordinator explicitly approved these additions after the initial task exposed missing shared types:

- `Message.media.kind?` and `.url?`.
- `Chat.lastMessage?` with `{ at, sender?, text }`.
- `GET /api/chats/sync/:id` with aggregate state and contact/group states/codes; POST response shape remains `{ operationId }`.
- Task item 5: message detail endpoint query.
- `PanelError.error.message?` declares the explanation requested by task item 3.
- Narrow exception outside the original allowlist: `server/src/native/client.ts` retains the upstream explanation separately for panel use, per coordinator authorization. OneBot response wording/message rules are unchanged.

No other contract/design deviations. No new durable stores. Message retention and `includeBody` behavior remain controlled by existing config.

## Limits and follow-up

- `in24h` counts retained inbound projections. If no retained projection remains, a recent `last_inbound_at` establishes one recorded activity; this is a lower bound, not a complete historical total after eviction or with logging disabled. No new activity database was introduced.
- Group member counts describe the upstream saved member list, not proof of complete server-side membership. Missing upstream reads leave optional fields absent.
- Forward title/lines come from the upstream readable body summary; no structured forwarded children are invented. Media duration remains absent unless upstream supplies it.
- Sync IDs are process-local, retain the latest 100 sync requests, and disappear on restart. Reads poll both original upstream operation IDs.
- Newly authorized media URL, chat preview/sync-status and error message fields need the coordinator’s planned frontend follow-up to be displayed. The existing frontend still reads error wording; this task intentionally changes no web files.
- Domain/origin changes require restart, as documented. Real proxy, browser rendering, login, media quality and real-recipient delivery were not exercised.

## Commits

- `7ea63d7` feat(panel): declare missing read fields and preserve native explanations
- `f556a2a` feat(panel): populate message send chat projections and proxy origin
- Report commit follows these implementation commits.
