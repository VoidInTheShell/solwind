# Shared Python client

Requires Python 3.11 or later. Runtime dependencies are `websockets>=15,<17`
(the asyncio connection API uses its `proxy` parameter) and `httpx>=0.27,<1`.
The package exports type annotations and a `py.typed` marker.

## Installation and verification

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev]'
.venv/bin/python -m pytest -q
.venv/bin/python -m build
```

All tests use in-process fake WS/HTTP services on loopback, synthetic identities,
and temporary files. No gateway, daemon, login or real message is used.

## Connections and events

`WechatOneBotClient.forward(url, access_token=...)` connects to a gateway
`wsServer`; `reverse(host=..., port=..., path=..., access_token=...)` listens for
a gateway `wsClient`. Both support async context management and `start`, `close`,
`wait_until_ready`. Reverse `start()` returns once listening; read `bound_url`
or `bound_port`, then wait for readiness after the gateway connects.

Every API connection calls `get_version_info` and requires `platform=wechat`.
`app_name`, `app_version`, `version_info` expose the reported identity, including
configured compatibility names. Capabilities are discovered at connection time
by default; `auto_discover_capabilities=False` disables that query.

Use `on_message`, `on_notice`, `on_request`, `on_meta_event`, or `on_event` as
decorators or registration methods. Async handlers can await actions; event
delivery remains sequential per connection. `subscribe(maxsize=256)` supplies
an async context manager yielding an asyncio queue; a full subscriber drops its
oldest item. Lifecycle and heartbeat models update `online`, `good`,
`last_lifecycle`, `last_heartbeat_at` and `heartbeat_interval_ms`.

Typed models include private/group messages, recall/system/member notices,
friend requests, lifecycle and heartbeat events. Unknown variants retain their
raw fields. Use `native_user_id`, `native_group_id`, `native_message_id`,
`native_server_id` and `wechat.extra` for native identity and extensions.
Store native identities in plugin sessions, memories and administrator lists.
Mapped numeric IDs belong in action parameters only.

## Sending

```python
from wechat_onebot_client import WechatOneBotClient, text_segment

async def reply(url, token, native_user, business_request_id):
    async with WechatOneBotClient.forward(url, access_token=token) as client:
        return await client.send_to_native_user(
            native_user,
            [text_segment("Example reply")],
            request_id=business_request_id,
        )
```

`send_private_msg`, `send_group_msg`, `send_msg`, `send_to_native_user`,
`send_to_native_group` and `send_share` return `SendOutcome`. Use the same
business `request_id`, native target, message and optional `step` across retries,
or derive and persist an explicit `idempotency_key` with
`derive_idempotency_key`. Different replies within one business request need
distinct steps. A numeric-target send can supply `target_key` with its native
identity. Derived keys do not depend on the current identity cache.

If neither key nor request ID is provided, a key is generated once for that
invocation; it survives internal retries only. For caller/process retries,
persist the returned key (also attached to transport/action exceptions) or
always supply a business request ID.

Caller-supplied keys pass through unchanged for sends and status queries. The
gateway validates them at its boundary; errors surface as typed action errors.

`1503` retries according to `SendRetryPolicy` using the identical key. `1500`
raises `InternalGatewayError`. `1504` reads `data.state`: `inflight` polls the
read-only status action; `needs_review` immediately returns an uncertain result.
The polling deadline includes status-call time and can also limit poll count.
Exhaustion returns `still_inflight=True`; it never triggers another send.
Terminal failure raises `SendFailedAfterPollError`. A confirmed result means
gateway/upstream acceptance, with no assertion about recipient delivery.

## Actions, segments and media

`call_action_raw` returns `ActionResponse`; `call_action` raises typed exceptions
for non-success responses. Calls match arbitrary JSON echoes and have configurable
timeouts. Disconnection fails outstanding calls; it never replays them.

Convenience methods cover login/status/version, directories, message/history,
group operations, friend approval, media retrieval and native ID resolution.
`resolve_id`, `resolve_to_numeric_id` and `resolve_to_native_id` wrap the ID action;
the per-connection cache clears on reconnect.

Segment dataclasses and `*_segment` builders cover text, at, reply, image, record,
video, file, share and location. `parse_message`, `parse_segment`, `serialize_message`
and CQ codecs preserve unknown segment kinds. `at` carries mapped `qq`; gateway
conversion owns upstream mentionName lookup and UTF-16 positions.

`download_media` and `client.download_media` accept result models/segments or
URL/file references. They return `DownloadedMedia` bytes, size and metadata.
HTTP errors distinguish expired tokens, not-ready responses and other failures;
callers can configure bounded not-ready retries and one URL refresh callback.
Local file reads require explicit opt-in. `MediaDownloadOptions.max_bytes`
defaults to no extra client limit; callers may configure their memory budget.

`get_capabilities` / `discover_capabilities` return `Capabilities` with action,
segment and media predicates. Plugins should enable tools from the gateway's
reported capabilities; any optional legacy fallback is an estimate only.

## Extension assumptions awaiting integration

Canonical names in `constants.py` follow `onebot.ts`:

| Method | Wire action | Parameters |
| --- | --- | --- |
| `get_send_status` | `wechat_get_send_status` | `idempotency_key` |
| `resolve_id` | `wechat_resolve_id` | `kind` plus `id` or `wechat_id` |
| `get_capabilities` | `wechat_get_capabilities` | empty object |
| `send_share` | `wechat_send_share` | target plus share fields and caller key |

The signed README prose says `get_wechat_send_status`; this package follows the
contract's `wechat_get_send_status`. `ExtensionActionNames` centralizes optional
overrides; default requests use the canonical spelling.

The contract leaves status `state` as string. Polling treats `accepted` as
successful, `failed` / `cancelled` as failure, and `needs_review` as uncertain,
matching the panel send-state vocabulary. Unknown states continue bounded
polling. Final numeric IDs come from `parts[].message_id`, with optional
top-level `message_id` tolerated for older peers. B1/coordinator must confirm
these state semantics and the final extension shapes during integration.

No private contract files or gateway wiring were introduced. Plugin framework
integration, published package distribution, and real gateway acceptance belong
to subsequent tasks.
