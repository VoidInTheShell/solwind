"""Exercise action calls from event handlers and opaque JSON echo values."""

import asyncio
import time

from wechat_onebot_client import SendRetryPolicy, WechatOneBotClient

from .fake_onebot_server import FakeSolWindGateway, failed_response


async def test_event_handler_can_call_action_and_preserves_event_order() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    completed = asyncio.Event()
    seen = []
    client = WechatOneBotClient.forward(url, action_timeout=0.2)

    @client.on_meta_event
    async def handler(event):
        # Includes the lifecycle frame buffered during initial handshake.
        status = await client.get_status()
        assert status.online
        seen.append(event.sub_type)
        if event.sub_type == "enable":
            completed.set()

    try:
        await client.start()
        assert client.capabilities is not None
        await gateway.push_lifecycle("enable")
        await asyncio.wait_for(completed.wait(), 1)
        assert seen == ["connect", "enable"]
    finally:
        await client.close()
        await gateway.close()


async def test_structured_echo_and_distinct_json_scalar_types() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url) as client:
            echoes = [{"request": ["fixture", 1]}, True, 1, "1"]
            responses = await asyncio.gather(*(
                client.call_action_raw("get_status", echo=echo) for echo in echoes
            ))
            assert [response.echo for response in responses] == echoes
            assert all(response.ok for response in responses)
    finally:
        await gateway.close()


async def test_send_key_does_not_change_when_identity_cache_is_populated() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url) as client:
            first = await client.send_private_msg(1000000101, "fixture", request_id="fixture-stable")
            await client.resolve_id(kind="user", numeric_id=1000000101)
            second = await client.send_private_msg(1000000101, "fixture", request_id="fixture-stable")
            assert first.idempotency_key == second.idempotency_key
    finally:
        await gateway.close()


async def test_clean_disconnect_obeys_reconnect_delay() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url, reconnect_initial_delay=0.15) as client:
            started = time.monotonic()
            await gateway.drop_all_connections(code=1000)
            await asyncio.sleep(0.05)
            assert client.reconnect_count == 0
            await client.wait_until_ready(timeout=1)
            assert time.monotonic() - started >= 0.14
    finally:
        await gateway.close()


async def test_inflight_poll_deadline_includes_slow_status_call() -> None:
    gateway = FakeSolWindGateway()
    gateway.on_action("send_private_msg", lambda _, params: failed_response(
        1504, data={"state": "inflight", "idempotency_key": params["idempotency_key"]}
    ))

    async def slow_status(_action, _params):
        await asyncio.sleep(1)

    gateway.on_action("wechat_get_send_status", slow_status)
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url) as client:
            started = time.monotonic()
            outcome = await client.send_private_msg(
                1000000101, "fixture", request_id="fixture-poll-deadline",
                retry_policy=SendRetryPolicy(inflight_poll_interval=0.01, inflight_poll_timeout=0.06),
            )
            assert outcome.still_inflight
            assert time.monotonic() - started < 0.15
            assert len([a for a in gateway.recorded_actions if a.action == "send_private_msg"]) == 1
    finally:
        await gateway.close()
