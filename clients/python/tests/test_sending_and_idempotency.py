"""Tests for Requirement 4: deterministic idempotency keys, transient 1503 retries,
non-retryable 1500, and 1504 handling per README 2026-11-30 sign-off §4."""

from __future__ import annotations

from typing import Any

import pytest

from wechat_onebot_client import (
    BadRequestActionError,
    InternalGatewayError,
    SendFailedAfterPollError,
    SendRetryPolicy,
    TransientGatewayError,
    WechatOneBotClient,
    derive_idempotency_key,
    text_segment,
)

from .fake_onebot_server import FakeSolWindGateway, failed_response, ok_response


def test_deterministic_idempotency_key_derivation() -> None:
    k1 = derive_idempotency_key(
        namespace="maibot",
        request_id="inbound:msg_fixture_001",
        target="fixture_room_100@chatroom",
        message=[text_segment("reply body")],
        step=0,
    )
    k2 = derive_idempotency_key(
        namespace="maibot",
        request_id="inbound:msg_fixture_001",
        target="fixture_room_100@chatroom",
        message=[{"type": "text", "data": {"text": "reply body"}}],
        step=0,
    )
    k_step1 = derive_idempotency_key(
        namespace="maibot",
        request_id="inbound:msg_fixture_001",
        target="fixture_room_100@chatroom",
        message=[text_segment("reply body")],
        step=1,
    )
    assert k1 == k2
    assert k1 != k_step1


@pytest.mark.parametrize("key", ["", " key with spaces ", "调用方键", "x" * 161])
async def test_caller_key_passed_unchanged_and_gateway_error_surfaced(key: str) -> None:
    gateway = FakeSolWindGateway()
    seen: list[tuple[str, str]] = []

    def reject_key(action: str, params: dict[str, Any]) -> dict[str, Any]:
        seen.append((action, params["idempotency_key"]))
        return failed_response(1400, message="Invalid key", wording="invalid_idempotency_key")

    gateway.on_action("send_private_msg", reject_key)
    gateway.on_action("wechat_get_send_status", reject_key)
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(url) as client:
            with pytest.raises(BadRequestActionError) as send_error:
                await client.send_private_msg(1000000101, "fixture", idempotency_key=key)
            with pytest.raises(BadRequestActionError) as status_error:
                await client.get_send_status(key)
            for error in (send_error.value, status_error.value):
                assert error.retcode == 1400
                assert error.wording == "invalid_idempotency_key"
                assert error.idempotency_key == key
        assert seen == [("send_private_msg", key), ("wechat_get_send_status", key)]
    finally:
        await gateway.close()


async def test_transient_1503_retries_with_identical_key_and_1500_does_not_retry() -> None:
    gateway = FakeSolWindGateway()
    send_attempts: list[str] = []

    def flaky_1503(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        send_attempts.append(str(params["idempotency_key"]))
        if len(send_attempts) < 3:
            return failed_response(
                1503,
                message="account_not_ready",
                wording="account_not_ready",
            )
        return ok_response(
            {
                "message_id": 700001,
                "wechat_message_ids": [700001],
                "dropped_segments": ["face"],
            }
        )

    gateway.on_action("send_private_msg", flaky_1503)
    url = await gateway.start_ws_server()

    policy = SendRetryPolicy(
        max_transient_retries=3,
        transient_initial_delay=0.01,
        transient_max_delay=0.02,
    )
    try:
        async with WechatOneBotClient.forward(
            url, namespace="astrbot", send_retry_policy=policy
        ) as client:
            outcome = await client.send_private_msg(
                1000000101,
                "hello after transient 1503",
                request_id="req-fixture-1503",
            )
            assert outcome.is_confirmed
            assert outcome.message_id == 700001
            assert outcome.dropped_segments == ("face",)
            assert len(send_attempts) == 3
            # Every retry MUST reuse the exact same derived idempotency key
            assert len(set(send_attempts)) == 1
            assert send_attempts[0] == outcome.idempotency_key

            # Retcode 1500 is an internal error: never retried
            internal_calls: list[str] = []

            def fail_1500(_action: str, params: dict[str, Any]) -> dict[str, Any]:
                internal_calls.append(str(params["idempotency_key"]))
                return failed_response(1500, message="internal_error", wording="internal_error")

            gateway.on_action("send_group_msg", fail_1500)
            with pytest.raises(InternalGatewayError) as err_info:
                await client.send_group_msg(
                    1050000201,
                    "will fail 1500",
                    request_id="req-fixture-1500",
                )
            assert err_info.value.retryable is False
            assert len(internal_calls) == 1
            assert err_info.value.idempotency_key == internal_calls[0]
    finally:
        await gateway.close()


async def test_1503_exhaustion_raises_retryable_error_preserving_same_key_on_caller_retry() -> None:
    gateway = FakeSolWindGateway()
    keys_seen: list[str] = []

    def always_busy(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        keys_seen.append(str(params["idempotency_key"]))
        return failed_response(1503, message="busy", wording="transport_busy")

    gateway.on_action("send_private_msg", always_busy)
    url = await gateway.start_ws_server()
    policy = SendRetryPolicy(max_transient_retries=1, transient_initial_delay=0.01)
    try:
        async with WechatOneBotClient.forward(
            url, namespace="hermes", send_retry_policy=policy
        ) as client:
            with pytest.raises(TransientGatewayError) as exc1:
                await client.send_private_msg(1000000101, "hi", request_id="same-biz-req")
            assert exc1.value.retryable is True

            # Caller retries later with the same business request_id -> identical key
            with pytest.raises(TransientGatewayError) as exc2:
                await client.send_private_msg(1000000101, "hi", request_id="same-biz-req")

            assert len(keys_seen) == 4  # 2 attempts per call
            assert len(set(keys_seen)) == 1
            assert exc1.value.idempotency_key == exc2.value.idempotency_key
    finally:
        await gateway.close()


async def test_1504_inflight_polls_send_status_until_accepted_without_resending() -> None:
    gateway = FakeSolWindGateway()
    send_invocations = 0
    status_polls = 0

    def return_1504_inflight(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        nonlocal send_invocations
        send_invocations += 1
        return failed_response(
            1504,
            message="Upstream still uploading large file; query status, do not resend.",
            wording="send_pending_inflight",
            data={
                "message_id": None,
                "idempotency_key": params["idempotency_key"],
                "state": "inflight",
                "wechat_message_ids": [800001],
            },
        )

    def poll_status(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        nonlocal status_polls
        status_polls += 1
        key = params["idempotency_key"]
        if status_polls < 3:
            return ok_response(
                {
                    "idempotency_key": key,
                    "state": "inflight",
                    "needs_review": False,
                    "parts": [
                        {"key": f"{key}#0", "state": "accepted", "message_id": 800001},
                        {"key": f"{key}#1", "state": "submitting", "progress": 0.65},
                    ],
                }
            )
        return ok_response(
            {
                "idempotency_key": key,
                "state": "accepted",
                "needs_review": False,
                "parts": [
                    {"key": f"{key}#0", "state": "accepted", "message_id": 800001},
                    {"key": f"{key}#1", "state": "accepted", "message_id": 800002},
                ],
            }
        )

    gateway.on_action("send_group_msg", return_1504_inflight)
    gateway.on_action("wechat_get_send_status", poll_status)
    url = await gateway.start_ws_server()

    policy = SendRetryPolicy(
        inflight_poll_interval=0.02,
        inflight_poll_max_interval=0.05,
        inflight_poll_timeout=2.0,
    )
    try:
        async with WechatOneBotClient.forward(url, send_retry_policy=policy) as client:
            outcome = await client.send_group_msg(
                1050000201,
                "multi-part media message",
                request_id="req-inflight-ok",
            )
            assert send_invocations == 1  # NEVER resent!
            assert status_polls == 3
            assert outcome.is_confirmed
            assert not outcome.is_uncertain
            assert outcome.message_id == 800002
            assert outcome.wechat_message_ids == (800001, 800002)
    finally:
        await gateway.close()


async def test_1504_needs_review_and_bounded_poll_timeout_and_poll_failure() -> None:
    gateway = FakeSolWindGateway()
    send_calls = 0

    # 1) Immediate needs_review on 1504 -> returns uncertain immediately without polling or resending
    def return_1504_needs_review(_action: str, params: dict[str, Any]) -> dict[str, Any]:
        nonlocal send_calls
        send_calls += 1
        return failed_response(
            1504,
            message="Send outcome unknown; awaiting read-only review.",
            wording="send_outcome_unknown",
            data={
                "message_id": None,
                "idempotency_key": params["idempotency_key"],
                "state": "needs_review",
                "wechat_message_ids": [],
            },
        )

    status_called = False

    def unexpected_poll(_action: str, _params: dict[str, Any]) -> dict[str, Any]:
        nonlocal status_called
        status_called = True
        return ok_response({})

    gateway.on_action("send_private_msg", return_1504_needs_review)
    gateway.on_action("wechat_get_send_status", unexpected_poll)
    url = await gateway.start_ws_server()

    try:
        async with WechatOneBotClient.forward(url) as client:
            uncertain = await client.send_private_msg(
                1000000101,
                "ambiguous result",
                request_id="req-needs-review",
            )
            assert send_calls == 1
            assert status_called is False
            assert uncertain.is_uncertain
            assert uncertain.needs_review is True
            assert uncertain.message_id is None

            # 2) Inflight that exceeds bounded poll budget -> returns uncertain (still_inflight=True)
            def return_inflight(_action: str, params: dict[str, Any]) -> dict[str, Any]:
                return failed_response(
                    1504,
                    message="Still processing",
                    wording="send_pending",
                    data={
                        "message_id": None,
                        "idempotency_key": params["idempotency_key"],
                        "state": "inflight",
                        "wechat_message_ids": [],
                    },
                )

            def stay_inflight(_action: str, params: dict[str, Any]) -> dict[str, Any]:
                return ok_response(
                    {
                        "idempotency_key": params["idempotency_key"],
                        "state": "inflight",
                        "needs_review": False,
                        "parts": [{"key": "p0", "state": "submitting", "progress": 0.2}],
                    }
                )

            gateway.on_action("send_private_msg", return_inflight)
            gateway.on_action("wechat_get_send_status", stay_inflight)

            bounded_policy = SendRetryPolicy(
                inflight_poll_interval=0.02,
                inflight_poll_timeout=0.5,
                inflight_max_polls=2,
            )
            still_pending = await client.send_private_msg(
                1000000101,
                "huge video",
                request_id="req-bounded-timeout",
                retry_policy=bounded_policy,
            )
            assert still_pending.is_uncertain
            assert still_pending.still_inflight is True
            assert still_pending.needs_review is False

            # 3) Inflight settling into terminal failure during polling -> SendFailedAfterPollError
            def settle_failed(_action: str, params: dict[str, Any]) -> dict[str, Any]:
                return ok_response(
                    {
                        "idempotency_key": params["idempotency_key"],
                        "state": "failed",
                        "needs_review": False,
                        "parts": [
                            {
                                "key": "p0",
                                "state": "failed",
                                "error_code": "cdn_upload_failed",
                            }
                        ],
                    }
                )

            gateway.on_action("wechat_get_send_status", settle_failed)
            with pytest.raises(SendFailedAfterPollError) as poll_err:
                await client.send_private_msg(
                    1000000101,
                    "broken upload",
                    request_id="req-poll-failed",
                    retry_policy=bounded_policy,
                )
            assert poll_err.value.terminal_state == "failed"
            assert poll_err.value.error_code == "cdn_upload_failed"
    finally:
        await gateway.close()
