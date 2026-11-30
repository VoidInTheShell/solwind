# wechat-onebot-client

Shared OneBot v11 client library for SolWind WeChat backend plugins (MaiBot, AstrBot, and Hermes).

## Features

- Forward WebSocket client (`wsServer` endpoints) with exponential reconnect backoff and Bearer token authentication.
- Reverse WebSocket server (`wsClient` endpoints) with token verification, `X-Self-ID` / `X-Client-Role` handling, and echo-matched action calls.
- Automatic `get_version_info` handshake enforcing `platform == "wechat"` and exposing `app_name`.
- Typed OneBot v11 event models (`message`, `message_sent`, `notice`, `request`, `meta_event`) with `wechat` native ID accessors (`wxid` / `@chatroom`) for long-lived identities.
- Deterministic idempotency key derivation from caller business requests, automatic retry on transient `1503`, bounded `wechat_get_send_status` polling on `1504` (`state == "inflight"`), and uncertain outcome surfacing on `state == "needs_review"` without resending under a new key.
- Segment builders and parsers (`text`, `at`, `reply`, `image`, `record`, `video`, `file`, `share`), media download helper with expired/not-ready classification and optional URL refresh, and `wechat_get_capabilities` discovery.
