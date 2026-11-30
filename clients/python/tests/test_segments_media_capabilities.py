"""Tests for Requirement 5: segment builders/parsers, media download helper,
capability discovery, and centralized extension action constants."""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import pytest

from wechat_onebot_client import (
    ACTION_GET_FRIEND_MSG_HISTORY,
    ACTION_GET_GROUP_MSG_HISTORY,
    ACTION_WECHAT_GET_CAPABILITIES,
    ACTION_WECHAT_GET_SEND_STATUS,
    ACTION_WECHAT_RESOLVE_ID,
    ACTION_WECHAT_SEND_SHARE,
    AtSegment,
    ExtensionActionNames,
    FileSegment,
    ForwardSegment,
    ImageSegment,
    LocationSegment,
    MediaDownloadError,
    MediaDownloadOptions,
    MediaExpiredError,
    MediaNotReadyError,
    MediaTooLargeError,
    RecordResult,
    RecordSegment,
    ReplySegment,
    ShareSegment,
    TextSegment,
    UnknownSegment,
    UnsupportedSegment,
    VideoSegment,
    WechatOneBotClient,
    at_all_segment,
    at_segment,
    constants,
    download_media,
    extract_mentions,
    extract_plain_text,
    extract_reply_id,
    file_segment,
    format_cq_message,
    image_segment,
    parse_message,
    record_segment,
    reply_segment,
    serialize_message,
    share_segment,
    text_segment,
    video_segment,
)

from .fake_onebot_server import (
    FakeMediaServer,
    FakeSolWindGateway,
    MediaRouteReply,
    failed_response,
    ok_response,
)


def test_segment_builders_parsers_and_cq_roundtrip() -> None:
    built = [
        reply_segment(500001),
        at_segment(1000000101),
        at_all_segment(),
        text_segment("Check [this] & that, please!"),
        image_segment("http://127.0.0.1/media/tok1", image_quality="original"),
        record_segment("http://127.0.0.1/media/tok2"),
        video_segment("http://127.0.0.1/media/tok3", name="clip.mp4", size=1024),
        file_segment(file_id="fid_fixture_99", name="spec.pdf", size=4096),
        share_segment("https://example.invalid/post", "Post Title", content="Summary"),
    ]
    wire = serialize_message(built)
    assert isinstance(wire, list)
    parsed = parse_message(wire)
    assert parsed == built
    assert isinstance(parsed[0], ReplySegment)
    assert isinstance(parsed[1], AtSegment) and not parsed[1].is_all
    assert isinstance(parsed[2], AtSegment) and parsed[2].is_all
    assert isinstance(parsed[3], TextSegment)
    assert isinstance(parsed[4], ImageSegment) and parsed[4].image_quality == "original"
    assert isinstance(parsed[5], RecordSegment)
    assert isinstance(parsed[6], VideoSegment) and parsed[6].name == "clip.mp4"
    assert isinstance(parsed[7], FileSegment) and parsed[7].file_id == "fid_fixture_99"
    assert isinstance(parsed[8], ShareSegment)

    assert extract_reply_id(parsed) == 500001
    assert extract_mentions(parsed) == [1000000101, "all"]
    assert extract_plain_text(parsed) == "Check [this] & that, please!"

    # CQ formatting & parsing with special characters (&, [, ], ,)
    cq = format_cq_message(built[:5])
    reparsed_cq = parse_message(cq)
    assert extract_plain_text(reparsed_cq) == "Check [this] & that, please!"
    assert extract_reply_id(reparsed_cq) == 500001
    assert extract_mentions(reparsed_cq) == [1000000101, "all"]

    # Inbound-only & unknown segments degrade cleanly
    inbound_extra = parse_message(
        [
            {"type": "location", "data": {"lat": 31.23, "lon": 121.47, "title": "Spot"}},
            {"type": "wechat_forward", "data": {"summary": "Chat History"}},
            {"type": "wechat_unsupported", "data": {"type": 49, "app_type": 2000, "summary": "[Transfer]"}},
            {"type": "custom_future_seg", "data": {"foo": "bar"}},
        ]
    )
    assert isinstance(inbound_extra[0], LocationSegment)
    assert isinstance(inbound_extra[1], ForwardSegment)
    assert isinstance(inbound_extra[2], UnsupportedSegment) and inbound_extra[2].app_type == 2000
    assert isinstance(inbound_extra[3], UnknownSegment) and inbound_extra[3].data == {"foo": "bar"}


async def test_media_download_helper_http_refresh_not_ready_base64_and_local(
    tmp_path: Path,
) -> None:
    media_srv = FakeMediaServer()
    await media_srv.start()
    gateway = FakeSolWindGateway()

    img_bytes = b"\x89PNG\r\n\x1a\nfixture-image"
    pdf_bytes = b"%PDF-1.7 fixture document"
    voice_bytes = b"RIFFfixture-wav"

    expired_img_url = media_srv.set_route(
        "/media/expired-tok",
        MediaRouteReply(
            status=410,
            body=b'{"error":{"code":"media_token_expired","wording":"token expired"}}',
            headers={"Content-Type": "application/json"},
        ),
    )
    fresh_img_url = media_srv.set_route(
        "/media/fresh-tok",
        MediaRouteReply(
            status=200,
            body=img_bytes,
            headers={
                "Content-Type": "image/png",
                "Content-Disposition": 'inline; filename="photo.png"',
            },
        ),
    )
    flaky_ready_url = media_srv.set_route(
        "/media/not-ready-then-ok",
        [
            MediaRouteReply(
                status=503,
                body=b'{"error":{"code":"media_not_ready","wording":"transfer in progress"}}',
                headers={"Content-Type": "application/json"},
            ),
            MediaRouteReply(
                status=200,
                body=pdf_bytes,
                headers={"Content-Type": "application/pdf"},
            ),
        ],
    )

    gateway.on_action(
        "get_image",
        lambda _a, _p: ok_response({"file": "img_handle_1", "url": fresh_img_url}),
    )
    gateway.on_action(
        "get_private_file_url",
        lambda _a, _p: ok_response({"url": flaky_ready_url}),
    )

    ws_url = await gateway.start_ws_server()
    try:
        # 1) Standalone expired URL raises MediaExpiredError
        with pytest.raises(MediaExpiredError) as exp_err:
            await download_media(expired_img_url)
        assert exp_err.value.error_code == "media_token_expired"

        # 2) Client-integrated download refreshes expired ImageSegment URL via get_image
        async with WechatOneBotClient.forward(ws_url) as client:
            stale_seg = image_segment("img_handle_1", url=expired_img_url)
            dl_img = await client.download_media(stale_seg)
            assert dl_img.data == img_bytes
            assert dl_img.content_type == "image/png"
            assert dl_img.file_name == "photo.png"

            # 3) FileSegment with only file_id resolves via get_private_file_url + retries not_ready
            f_seg = file_segment(file_id="fid_fixture_doc", name="report.pdf")
            with pytest.raises(MediaNotReadyError):
                await download_media(flaky_ready_url)

            # Re-prime flaky sequence (1st 503, 2nd 200) and allow retry_not_ready=1
            media_srv.set_route(
                "/media/not-ready-then-ok",
                [
                    MediaRouteReply(
                        status=503,
                        body=b'{"error":{"code":"media_not_ready","wording":"waiting"}}',
                        headers={"Content-Type": "application/json"},
                    ),
                    MediaRouteReply(
                        status=200,
                        body=pdf_bytes,
                        headers={"Content-Type": "application/pdf"},
                    ),
                ],
            )
            dl_doc = await client.download_media(
                f_seg,
                options=MediaDownloadOptions(retry_not_ready=1, retry_not_ready_delay=0.02),
            )
            assert dl_doc.data == pdf_bytes
            assert dl_doc.file_name == "report.pdf"

        # 4) RecordResult inline base64 and base64:// URI
        rec_res = RecordResult(
            file="voice_1.wav",
            url="",
            base64=base64.b64encode(voice_bytes).decode("ascii"),
            file_name="voice_1.wav",
        )
        dl_voice = await download_media(rec_res)
        assert dl_voice.data == voice_bytes
        assert dl_voice.file_name == "voice_1.wav"

        # 5) max_bytes limit enforced
        with pytest.raises(MediaTooLargeError):
            await download_media(
                fresh_img_url,
                options=MediaDownloadOptions(max_bytes=4),
            )

        # 6) Local file:// URI confined to allowed_local_dirs
        allowed_dir = tmp_path / "allowed"
        allowed_dir.mkdir()
        outside_file = tmp_path / "secret.bin"
        inside_file = allowed_dir / "clip.bin"
        outside_file.write_bytes(b"nope")
        inside_file.write_bytes(b"local-ok")

        with pytest.raises(MediaDownloadError):
            await download_media(inside_file.as_uri())  # allow_local_files=False by default

        with pytest.raises(MediaDownloadError):
            await download_media(outside_file.as_uri(), allowed_local_dirs=[allowed_dir])

        dl_local = await download_media(inside_file.as_uri(), allowed_local_dirs=[allowed_dir])
        assert dl_local.data == b"local-ok"
    finally:
        await gateway.close()
        await media_srv.close()


async def test_capability_discovery_and_centralized_extension_constants() -> None:
    # Verify centralized constants match server/src/contract/onebot.ts
    assert constants.ACTION_WECHAT_RESOLVE_ID == ACTION_WECHAT_RESOLVE_ID == "wechat_resolve_id"
    assert (
        constants.ACTION_WECHAT_GET_SEND_STATUS
        == ACTION_WECHAT_GET_SEND_STATUS
        == "wechat_get_send_status"
    )
    assert (
        constants.ACTION_WECHAT_GET_CAPABILITIES
        == ACTION_WECHAT_GET_CAPABILITIES
        == "wechat_get_capabilities"
    )
    assert constants.ACTION_WECHAT_SEND_SHARE == ACTION_WECHAT_SEND_SHARE == "wechat_send_share"
    assert constants.ACTION_GET_GROUP_MSG_HISTORY == ACTION_GET_GROUP_MSG_HISTORY
    assert constants.ACTION_GET_FRIEND_MSG_HISTORY == ACTION_GET_FRIEND_MSG_HISTORY

    gateway = FakeSolWindGateway()
    url = await gateway.start_ws_server()
    try:
        async with WechatOneBotClient.forward(
            url, auto_discover_capabilities=True
        ) as client:
            caps = client.capabilities
            assert caps is not None
            assert caps.platform == "wechat"
            assert caps.supports_action("send_private_msg")
            assert not caps.supports_action("send_poke")
            assert caps.supports_segment("image")
            assert caps.supports_media("file")
            assert caps.max_send_bytes("image") == 10485760
            assert caps.max_send_bytes("video") == 26214400  # falls back to upload_max_bytes

        # Also test fallback_on_unsupported=True and custom ExtensionActionNames override
        custom_names = ExtensionActionNames(get_capabilities="get_wechat_capabilities_legacy")
        gateway.on_action(
            "get_wechat_capabilities_legacy",
            lambda _a, _p: failed_response(1404, message="unsupported_action"),
        )
        gateway.on_action("can_send_image", lambda _a, _p: ok_response({"yes": True}))
        gateway.on_action("can_send_record", lambda _a, _p: ok_response({"yes": False}))

        async with WechatOneBotClient.forward(
            url, extension_actions=custom_names
        ) as legacy_client:
            fallback_caps = await legacy_client.discover_capabilities(
                fallback_on_unsupported=True
            )
            assert fallback_caps.supports_media("image") is True
            assert fallback_caps.supports_media("record") is False
            assert fallback_caps.supports_segment("text") is True
    finally:
        await gateway.close()
