# agent-wechat-onebot

Independent OneBot v11 gateway for the agent-wechat native HTTP/SSE API. Do not copy SnowLuma source or extract its native binaries. The default management image bundles the official agent-wechat v3.2.1 `wx` release binary (sha256 pinned in `Dockerfile.native`), with license and third-party notices from the same pinned source commit. Do not modify the neighboring repositories.

- Use Node.js ESM, built-in SQLite, and the `ws` package; keep dependencies minimal.
- Validate backend identity, account, messages and inputs at boundaries. Preserve opaque native IDs as strings.
- Persist send intent before network effects; never automatically resubmit an uncertain send. Preserve caller-supplied idempotency keys and distinguish acceptance from recipient delivery.
- Persist incoming messages/outbox/cursor transactionally before native ACK. Report replay gaps and unsupported message types; do not silently claim support.
- Never log tokens or message bodies. Automated message/login tests use temporary data and fake HTTP/SSE servers only; actual bundled-daemon packaging smoke must disable external networking and never start login or send. The user explicitly requested automatic real QR display in the deployed instance; phone approval remains user-controlled. Never send a real message without an explicitly confirmed test destination.
- Keep files private and use a single process per database. Do not delete history or pending records automatically.
- Run `npm test`, `npm run check`, and the isolated container smoke test before delivery. Document any runtime/build checks not executed.
