"""Tests covering directory, message history, send_msg, send_share, and management actions."""

from __future__ import annotations

import pytest

from wechat_onebot_client import (
    UnsupportedActionError,
    WechatOneBotClient,
    text_segment,
)

from .fake_onebot_server import FakeSolWindGateway, ok_response


async def test_directory_history_share_and_unsupported_actions() -> None:
    gateway = FakeSolWindGateway()
    gateway.on_action(
        "get_friend_list",
        lambda _a, _p: ok_response(
            [
                {
                    "user_id": 1000000101,
                    "nickname": "Alice",
                    "remark": "A",
                    "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
                }
            ]
        ),
    )
    gateway.on_action(
        "get_group_list",
        lambda _a, _p: ok_response(
            [
                {
                    "group_id": 1050000201,
                    "group_name": "Fixture Room",
                    "member_count": 12,
                    "wechat": {"platform": "wechat", "group": "fixture_room_100@chatroom"},
                }
            ]
        ),
    )
    gateway.on_action(
        "get_group_member_list",
        lambda _a, _p: ok_response(
            [
                {
                    "group_id": 1050000201,
                    "user_id": 1000000101,
                    "nickname": "Alice",
                    "card": "",
                    "role": "owner",
                    "wechat": {
                        "platform": "wechat",
                        "user": "wxid_fixture_alice",
                        "group": "fixture_room_100@chatroom",
                    },
                }
            ]
        ),
    )
    gateway.on_action(
        "get_msg",
        lambda _a, params: ok_response(
            {
                "time": 1764460100,
                "message_type": "group",
                "message_id": params["message_id"],
                "group_id": 1050000201,
                "sender": {
                    "user_id": 1000000101,
                    "nickname": "Alice",
                    "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
                },
                "message": [{"type": "text", "data": {"text": "quoted msg"}}],
                "raw_message": "quoted msg",
                "wechat": {
                    "platform": "wechat",
                    "message_id": "msg_fixture_001",
                    "server_id": "9007199254740999777",
                    "thread_id": "fixture_room_100@chatroom",
                },
            }
        ),
    )
    gateway.on_action(
        "get_group_msg_history",
        lambda _a, _p: ok_response(
            {
                "messages": [
                    {
                        "time": 1764460099,
                        "message_type": "group",
                        "message_id": 500001,
                        "group_id": 1050000201,
                        "sender": {
                            "user_id": 1000000101,
                            "nickname": "Alice",
                            "wechat": {"platform": "wechat", "user": "wxid_fixture_alice"},
                        },
                        "message": [{"type": "text", "data": {"text": "history 1"}}],
                        "raw_message": "history 1",
                        "wechat": {"platform": "wechat", "message_id": "msg_fixture_001"},
                    }
                ]
            }
        ),
    )
    gateway.on_action("delete_msg", lambda _a, _p: ok_response(None))
    gateway.on_action("set_group_name", lambda _a, _p: ok_response(None))

    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url, namespace="maibot") as client:
            friends = await client.get_friend_list()
            assert len(friends) == 1
            assert friends[0].native_user_id == "wxid_fixture_alice"

            groups = await client.get_group_list()
            assert len(groups) == 1
            assert groups[0].native_group_id == "fixture_room_100@chatroom"
            assert groups[0].member_count == 12

            members = await client.get_group_member_list(1050000201)
            assert len(members) == 1
            assert members[0].display_name == "Alice"
            assert members[0].role == "owner"

            msg = await client.get_msg(500001)
            assert msg.plain_text == "quoted msg"
            assert msg.native_server_id == "9007199254740999777"

            history = await client.get_group_msg_history(1050000201, count=10)
            assert len(history) == 1
            assert history[0].plain_text == "history 1"

            send_res = await client.send_msg(
                [text_segment("unified send_msg")],
                group_id=1050000201,
                request_id="req-send-msg",
            )
            assert send_res.is_confirmed

            share_res = await client.send_share(
                url="https://example.invalid/doc",
                title="Fixture Doc",
                content="Overview",
                user_id=1000000101,
                request_id="req-share-msg",
            )
            assert share_res.is_confirmed

            await client.delete_msg(500001)
            await client.set_group_name(1050000201, "Updated Fixture Room")

            # Deliberately unsupported QQ action returns 1404 -> UnsupportedActionError
            with pytest.raises(UnsupportedActionError) as exc_info:
                await client.call_action("send_poke", {"user_id": 1000000101})
            assert exc_info.value.retcode == 1404
    finally:
        await gateway.close()
