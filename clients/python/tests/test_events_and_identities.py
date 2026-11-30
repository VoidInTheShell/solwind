"""Tests for Requirement 3: typed event models, wechat native ID accessors,
large server_id string preservation, and native-first identity resolution."""

from __future__ import annotations

import asyncio

from wechat_onebot_client import (
    FriendRecallNoticeEvent,
    FriendRequestEvent,
    GroupMemberChangeNoticeEvent,
    GroupMessageEvent,
    GroupRecallNoticeEvent,
    PrivateMessageEvent,
    UnknownEvent,
    UnknownNoticeEvent,
    WechatOneBotClient,
    WechatSystemNoticeEvent,
    parse_event,
)

from .fake_onebot_server import FakeSolWindGateway


async def test_typed_events_and_native_wechat_identities() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    large_server_id = "9007199254740999123"  # Exceeds 2^53 - 1 (JS MAX_SAFE_INTEGER)

    async with WechatOneBotClient.forward(url) as client:
        try:
            async with client.subscribe() as stream:
                # Drain initial lifecycle.connect if queued after subscribe
                await gateway.push_event(
                    {
                        "time": 1764460000,
                        "self_id": gateway.self_id,
                        "post_type": "message",
                        "message_type": "private",
                        "sub_type": "friend",
                        "message_id": 500001,
                        "user_id": 1000000101,
                        "message": [{"type": "text", "data": {"text": "hello solwind"}}],
                        "raw_message": "hello solwind",
                        "font": 0,
                        "sender": {
                            "user_id": 1000000101,
                            "nickname": "Alice",
                            "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
                        },
                        "wechat": {
                            "platform": "wechat",
                            "user": "wxid_fixture_alice",
                            "message_id": "msg_fixture_001",
                            "server_id": large_server_id,
                            "thread_id": "wxid_fixture_alice",
                            "future_flag": "kept",
                        },
                    }
                )
                ev1 = await asyncio.wait_for(stream.get(), timeout=1.0)
                assert isinstance(ev1, PrivateMessageEvent)
                assert ev1.is_private and not ev1.is_group and not ev1.is_self_sent
                assert ev1.plain_text == "hello solwind"
                assert ev1.native_user_id == "wxid_fixture_alice"
                assert ev1.native_message_id == "msg_fixture_001"
                assert ev1.native_server_id == large_server_id
                assert isinstance(ev1.native_server_id, str)
                assert ev1.session_key == "wxid_fixture_alice"
                assert ev1.wechat.extra["future_flag"] == "kept"

                # Group message with empty card falls back to nickname; session_key uses @chatroom
                await gateway.push_event(
                    {
                        "time": 1764460005,
                        "self_id": gateway.self_id,
                        "post_type": "message",
                        "message_type": "group",
                        "sub_type": "normal",
                        "message_id": 500002,
                        "group_id": 1050000201,
                        "user_id": 1000000102,
                        "anonymous": None,
                        "message": [
                            {"type": "at", "data": {"qq": gateway.self_id}},
                            {"type": "text", "data": {"text": " ping"}},
                        ],
                        "raw_message": f"[CQ:at,qq={gateway.self_id}] ping",
                        "font": 0,
                        "sender": {
                            "user_id": 1000000102,
                            "nickname": "Bob",
                            "card": "",
                            "role": "member",
                            "wechat": {
                                "platform": "wechat",
                                "user": "wxid_fixture_bob",
                                "role_known": False,
                            },
                        },
                        "wechat": {
                            "platform": "wechat",
                            "user": "wxid_fixture_bob",
                            "group": "fixture_room_100@chatroom",
                            "message_id": "msg_fixture_002",
                            "server_id": large_server_id,
                            "thread_id": "fixture_room_100@chatroom",
                            "role_known": False,
                        },
                    }
                )
                ev2 = await asyncio.wait_for(stream.get(), timeout=1.0)
                assert isinstance(ev2, GroupMessageEvent)
                assert ev2.is_group
                assert ev2.native_group_id == "fixture_room_100@chatroom"
                assert ev2.native_user_id == "wxid_fixture_bob"
                assert ev2.session_key == "fixture_room_100@chatroom"
                assert ev2.sender.display_name == "Bob"
                assert ev2.wechat.role_known is False
                assert ev2.mentions == [gateway.self_id]

                # Self-sent message (`message_sent`)
                await gateway.push_event(
                    {
                        "time": 1764460006,
                        "self_id": gateway.self_id,
                        "post_type": "message_sent",
                        "message_type": "private",
                        "sub_type": "friend",
                        "message_id": 500003,
                        "user_id": gateway.self_id,
                        "message": "from phone",
                        "raw_message": "from phone",
                        "font": 0,
                        "sender": {
                            "user_id": gateway.self_id,
                            "nickname": "Me",
                            "wechat": {"platform": "wechat", "user": "wxid_fixture_self"},
                        },
                        "wechat": {
                            "platform": "wechat",
                            "user": "wxid_fixture_self",
                            "thread_id": "wxid_fixture_alice",
                        },
                    }
                )
                ev3 = await asyncio.wait_for(stream.get(), timeout=1.0)
                assert isinstance(ev3, PrivateMessageEvent)
                assert ev3.is_self_sent
                assert ev3.plain_text == "from phone"
        finally:
            await gateway.close()


def test_notice_request_and_unknown_event_models() -> None:
    f_recall = parse_event(
        {
            "time": 100,
            "self_id": 1,
            "post_type": "notice",
            "notice_type": "friend_recall",
            "user_id": 1000000101,
            "message_id": 500001,
            "wechat": {
                "platform": "wechat",
                "user": "wxid_fixture_alice",
                "message_id": "msg_fixture_001",
            },
        }
    )
    assert isinstance(f_recall, FriendRecallNoticeEvent)
    assert f_recall.native_user_id == "wxid_fixture_alice"
    assert f_recall.native_message_id == "msg_fixture_001"

    g_recall = parse_event(
        {
            "time": 101,
            "self_id": 1,
            "post_type": "notice",
            "notice_type": "group_recall",
            "group_id": 1050000201,
            "user_id": 1000000102,
            "operator_id": 1000000102,
            "message_id": 500002,
            "wechat": {
                "platform": "wechat",
                "group": "fixture_room_100@chatroom",
                "user": "wxid_fixture_bob",
            },
        }
    )
    assert isinstance(g_recall, GroupRecallNoticeEvent)
    assert g_recall.native_group_id == "fixture_room_100@chatroom"

    sys_notice = parse_event(
        {
            "time": 102,
            "self_id": 1,
            "post_type": "notice",
            "notice_type": "wechat_system",
            "message_id": 500004,
            "message": [{"type": "text", "data": {"text": "system tip"}}],
            "raw_message": "system tip",
            "group_id": 1050000201,
            "wechat": {"platform": "wechat", "group": "fixture_room_100@chatroom"},
        }
    )
    assert isinstance(sys_notice, WechatSystemNoticeEvent)
    assert sys_notice.raw_message == "system tip"

    member_change = parse_event(
        {
            "time": 103,
            "self_id": 1,
            "post_type": "notice",
            "notice_type": "group_increase",
            "sub_type": "invite",
            "group_id": 1050000201,
            "user_id": 1000000102,
            "operator_id": 1000000101,
            "wechat": {"platform": "wechat", "group": "fixture_room_100@chatroom"},
        }
    )
    assert isinstance(member_change, GroupMemberChangeNoticeEvent)
    assert member_change.sub_type == "invite"

    friend_req = parse_event(
        {
            "time": 104,
            "self_id": 1,
            "post_type": "request",
            "request_type": "friend",
            "user_id": 1000000101,
            "comment": "hello",
            "flag": "req_fixture_flag_1",
            "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
        }
    )
    assert isinstance(friend_req, FriendRequestEvent)
    assert friend_req.flag == "req_fixture_flag_1"
    assert friend_req.native_user_id == "wxid_fixture_alice"

    # Unknown notice_type and unknown post_type must degrade gracefully, never raise
    unknown_notice = parse_event(
        {"time": 105, "self_id": 1, "post_type": "notice", "notice_type": "future_notice"}
    )
    assert isinstance(unknown_notice, UnknownNoticeEvent)

    unknown_post = parse_event({"time": 106, "self_id": 1, "post_type": "future_post_type"})
    assert isinstance(unknown_post, UnknownEvent)


async def test_native_id_resolution_and_send_to_native_targets() -> None:
    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url, namespace="hermes") as client:
            # Resolve long-lived wxid & @chatroom to numeric action IDs via wechat_resolve_id
            resolved_user = await client.resolve_id(
                kind="user", wechat_id="wxid_fixture_alice"
            )
            assert resolved_user.id == 1000000101
            assert resolved_user.wechat_id == "wxid_fixture_alice"

            reverse_wxid = await client.resolve_to_native_id(
                "user", 1000000101, use_cache=False
            )
            assert reverse_wxid == "wxid_fixture_alice"

            # Send starting from long-lived native IDs; numeric IDs are used only on wire
            outcome_u = await client.send_to_native_user(
                "wxid_fixture_bob",
                "hello bob",
                request_id="turn-fixture-1",
            )
            assert outcome_u.is_confirmed

            outcome_g = await client.send_to_native_group(
                "fixture_room_100@chatroom",
                "hello room",
                request_id="turn-fixture-2",
            )
            assert outcome_g.is_confirmed

            send_calls = [
                c
                for c in gateway.recorded_actions
                if c.action in ("send_private_msg", "send_group_msg")
            ]
            assert send_calls[0].params["user_id"] == 1000000102
            assert send_calls[1].params["group_id"] == 1050000201
    finally:
        await gateway.close()
