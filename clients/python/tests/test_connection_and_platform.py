"""Tests for Requirement 1 (forward/reverse WS, auth, meta events, reconnect, echo/timeout)
and Requirement 2 (get_version_info platform == 'wechat' and app_name exposure)."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
import websockets.asyncio.client as ws_client
from websockets.exceptions import InvalidStatus

from wechat_onebot_client import (
    ActionTimeoutError,
    HeartbeatMetaEvent,
    LifecycleMetaEvent,
    PlatformMismatchError,
    TransportDisconnectedError,
    WechatOneBotClient,
)

from .fake_onebot_server import FakeSolWindGateway, ok_response


async def test_forward_ws_auth_platform_check_and_echo_matching() -> None:
    gateway = FakeSolWindGateway(
        app_name="SolWind",
        access_token="fixture_token_forward",
    )

    # Register an action with controllable delay to verify out-of-order echo matching
    async def delayed_echo_check(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        delay = float(params.get("delay", 0.0))
        await asyncio.sleep(delay)
        return ok_response({"marker": params.get("marker")})

    gateway.on_action("get_stranger_info", delayed_echo_check)
    url = await gateway.start_ws_server()

    try:
        async with WechatOneBotClient.forward(
            url,
            access_token="fixture_token_forward",
            action_timeout=2.0,
        ) as client:
            assert client.is_ready
            assert client.platform == "wechat"
            assert client.app_name == "SolWind"
            assert client.app_version == "0.1.0"
            assert client.last_lifecycle == "connect"

            # Fire two concurrent calls where the first finishes AFTER the second
            t1 = asyncio.create_task(
                client.call_action("get_stranger_info", {"marker": "slow", "delay": 0.08})
            )
            t2 = asyncio.create_task(
                client.call_action("get_stranger_info", {"marker": "fast", "delay": 0.01})
            )
            res_fast = await t2
            res_slow = await t1
            assert res_fast == {"marker": "fast"}
            assert res_slow == {"marker": "slow"}
    finally:
        await gateway.close()


async def test_forward_ws_compat_app_name_exposed() -> None:
    gateway = FakeSolWindGateway(app_name="SnowLuma", platform="wechat")
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url) as client:
            assert client.platform == "wechat"
            assert client.app_name == "SnowLuma"
    finally:
        await gateway.close()


async def test_platform_mismatch_rejected_and_buffered_events_dropped() -> None:
    gateway = FakeSolWindGateway(app_name="NapCat", platform="qq")
    url = await gateway.start_ws_server()
    received_events: list[Any] = []

    client = WechatOneBotClient.forward(url, action_timeout=2.0)
    client.on_event(received_events.append)
    try:
        with pytest.raises(PlatformMismatchError) as exc_info:
            await client.start(ready_timeout=2.0)
        assert exc_info.value.actual_platform == "qq"
        assert exc_info.value.app_name == "NapCat"
        # Buffered lifecycle.connect from unverified non-wechat peer must not leak
        assert received_events == []
    finally:
        await client.close()
        await gateway.close()


async def test_action_timeout_raises_and_cleans_up() -> None:
    gateway = FakeSolWindGateway()

    async def slow_action(_action: str, _params: dict[str, Any]) -> dict[str, Any]:
        await asyncio.sleep(0.5)
        return ok_response({"ok": True})

    gateway.on_action("get_status", slow_action)
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url, action_timeout=0.06) as client:
            with pytest.raises(ActionTimeoutError) as exc_info:
                await client.get_status()
            assert exc_info.value.action == "get_status"
    finally:
        await gateway.close()


async def test_forward_ws_reconnect_with_backoff_and_inflight_failure() -> None:
    gateway = FakeSolWindGateway()
    hang_started = asyncio.Event()

    async def hanging_action(_action: str, _params: dict[str, Any]) -> dict[str, Any]:
        hang_started.set()
        await asyncio.sleep(5.0)
        return ok_response({})

    gateway.on_action("get_friend_list", hanging_action)
    url = await gateway.start_ws_server()

    client = WechatOneBotClient.forward(
        url,
        reconnect_initial_delay=0.04,
        reconnect_max_delay=0.15,
        reconnect_multiplier=2.0,
    )
    try:
        await client.start(ready_timeout=2.0)
        assert client.reconnect_count == 0

        inflight = asyncio.create_task(client.get_friend_list())
        await asyncio.wait_for(hang_started.wait(), timeout=1.0)

        # Drop active server socket: in-flight call must fail immediately, then client reconnects
        await gateway.drop_all_connections()
        with pytest.raises(TransportDisconnectedError):
            await inflight

        # Wait for automatic reconnect to complete handshake
        for _ in range(40):
            if client.is_ready and client.reconnect_count >= 1:
                break
            await asyncio.sleep(0.03)

        assert client.is_ready
        assert client.reconnect_count >= 1
        status = await client.get_status()
        assert status.online is True
    finally:
        await client.close()
        await gateway.close()


async def test_lifecycle_and_heartbeat_meta_events_plus_watchdog_reconnect() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    meta_seen: list[str] = []

    client = WechatOneBotClient.forward(
        url,
        reconnect_initial_delay=0.03,
        reconnect_max_delay=0.1,
        heartbeat_timeout_multiplier=2.0,
    )

    @client.on_meta_event
    def _on_meta(ev: Any) -> None:
        if isinstance(ev, LifecycleMetaEvent):
            meta_seen.append(f"lifecycle:{ev.sub_type}")
        elif isinstance(ev, HeartbeatMetaEvent):
            meta_seen.append(f"heartbeat:{ev.interval}")

    try:
        await client.start(ready_timeout=2.0)
        await gateway.push_lifecycle("disable")
        await asyncio.sleep(0.02)
        assert client.online is False

        await gateway.push_lifecycle("enable")
        await asyncio.sleep(0.02)
        assert client.online is True

        # Push heartbeat with 60ms interval -> watchdog deadline = max(0.1, 0.06 * 2.0) = 0.12s
        await gateway.push_heartbeat(interval_ms=60)
        await asyncio.sleep(0.02)
        assert client.heartbeat_interval_ms == 60
        assert client.good is True
        assert "lifecycle:disable" in meta_seen
        assert "lifecycle:enable" in meta_seen
        assert "heartbeat:60" in meta_seen

        # Stay silent past watchdog deadline -> client closes stalled socket and reconnects
        await asyncio.sleep(0.25)
        for _ in range(30):
            if client.is_ready and client.reconnect_count >= 1:
                break
            await asyncio.sleep(0.02)
        assert client.reconnect_count >= 1
    finally:
        await client.close()
        await gateway.close()


async def test_reverse_ws_server_auth_path_and_bidirectional_actions() -> None:
    client = WechatOneBotClient.reverse(
        host="127.0.0.1",
        port=0,
        path="/ws",
        access_token="fixture_reverse_secret",
    )
    gateway = FakeSolWindGateway(
        app_name="SolWind",
        access_token="fixture_reverse_secret",
        self_id=1088000001,
    )
    try:
        await client.start()
        assert client.bound_url is not None
        assert client.bound_port is not None

        # Wrong token must be rejected with HTTP 401
        with pytest.raises(InvalidStatus) as auth_err:
            await ws_client.connect(
                client.bound_url,
                additional_headers={"Authorization": "Bearer wrong_token"},
                proxy=None,
            )
        assert auth_err.value.response.status_code == 401

        # Wrong path must be rejected with HTTP 404
        wrong_url = f"ws://127.0.0.1:{client.bound_port}/other"
        with pytest.raises(InvalidStatus) as path_err:
            await ws_client.connect(
                wrong_url,
                additional_headers={"Authorization": "Bearer fixture_reverse_secret"},
                proxy=None,
            )
        assert path_err.value.response.status_code == 404

        # Valid reverse WS connection from SolWind wsClient endpoint
        await gateway.connect_reverse_ws(client.bound_url)
        await client.wait_until_ready(timeout=2.0)

        assert client.platform == "wechat"
        assert client.app_name == "SolWind"
        assert client.self_id == 1088000001

        login = await client.get_login_info()
        assert login.user_id == 1088000001
        assert login.native_user_id == "wxid_fixture_self"

        # Disconnect & reconnect from gateway side
        await gateway.drop_all_connections()
        await asyncio.sleep(0.03)
        assert not client.is_ready

        await gateway.connect_reverse_ws(client.bound_url)
        await client.wait_until_ready(timeout=2.0)
        assert client.reconnect_count >= 1
    finally:
        await gateway.close()
        await client.close()


async def test_reverse_ws_split_api_event_roles_and_query_token() -> None:
    client = WechatOneBotClient.reverse(
        host="127.0.0.1",
        port=0,
        path="/onebot",
        access_token="fixture_query_secret",
    )
    received_texts: list[str] = []

    @client.on_message
    async def _handle_msg(ev: Any) -> None:
        received_texts.append(ev.plain_text)

    gateway = FakeSolWindGateway(access_token="")
    try:
        await client.start()
        assert client.bound_port is not None
        api_url = f"ws://127.0.0.1:{client.bound_port}/onebot?access_token=fixture_query_secret"
        ev_url = f"ws://127.0.0.1:{client.bound_port}/onebot?access_token=fixture_query_secret"

        await gateway.connect_reverse_ws(api_url, token="", role="Api")
        await gateway.connect_reverse_ws(ev_url, token="", role="Event")
        await client.wait_until_ready(timeout=2.0)

        status = await client.get_status()
        assert status.good is True

        await gateway.push_event(
            {
                "time": 1764460200,
                "self_id": gateway.self_id,
                "post_type": "message",
                "message_type": "private",
                "sub_type": "friend",
                "message_id": 500099,
                "user_id": 1000000101,
                "message": [{"type": "text", "data": {"text": "via split event role"}}],
                "raw_message": "via split event role",
                "font": 0,
                "sender": {
                    "user_id": 1000000101,
                    "nickname": "Alice",
                    "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
                },
                "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
            }
        )
        await asyncio.sleep(0.03)
        assert received_texts == ["via split event role"]
    finally:
        await gateway.close()
        await client.close()

