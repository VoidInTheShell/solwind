"""In-process fake SolWind OneBot v11 server & reverse-WS peer + fake media HTTP server."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from http import HTTPStatus
import json
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import websockets.asyncio.client as ws_client
import websockets.asyncio.server as ws_server
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

ActionHandler = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]] | dict[str, Any]]


def ok_response(data: Any, *, echo: Any = None, message: str = "", wording: str = "") -> dict[str, Any]:
    resp: dict[str, Any] = {
        "status": "ok",
        "retcode": 0,
        "data": data,
        "message": message,
        "wording": wording,
    }
    if echo is not None:
        resp["echo"] = echo
    return resp


def failed_response(
    retcode: int,
    *,
    message: str = "failed",
    wording: str = "failed",
    data: Any = None,
    echo: Any = None,
) -> dict[str, Any]:
    resp: dict[str, Any] = {
        "status": "failed",
        "retcode": retcode,
        "data": data,
        "message": message,
        "wording": wording,
    }
    if echo is not None:
        resp["echo"] = echo
    return resp


@dataclass
class RecordedAction:
    action: str
    params: dict[str, Any]
    echo: Any


class FakeSolWindGateway:
    """In-process fake OneBot v11 endpoint supporting both wsServer and wsClient modes."""

    def __init__(
        self,
        *,
        self_id: int = 1042000001,
        self_wxid: str = "wxid_fixture_self",
        app_name: str = "SolWind",
        app_version: str = "0.1.0",
        platform: str = "wechat",
        access_token: str = "",
        send_connect_lifecycle: bool = True,
        online: bool = True,
        good: bool = True,
    ) -> None:
        self.self_id = self_id
        self.self_wxid = self_wxid
        self.app_name = app_name
        self.app_version = app_version
        self.platform = platform
        self.access_token = access_token
        self.send_connect_lifecycle = send_connect_lifecycle
        self.online = online
        self.good = good

        self.recorded_actions: list[RecordedAction] = []
        self.custom_handlers: dict[str, ActionHandler] = {}
        self.id_map_user: dict[str, int] = {
            "wxid_fixture_alice": 1000000101,
            "wxid_fixture_bob": 1000000102,
            self_wxid: self_id,
        }
        self.id_map_group: dict[str, int] = {
            "fixture_room_100@chatroom": 1050000201,
        }
        self.id_map_message: dict[str, int] = {
            "msg_fixture_001": 500001,
        }

        self._server: ws_server.Server | None = None
        self._connections: set[ws_server.ServerConnection | ws_client.ClientConnection] = set()
        self._reverse_tasks: set[asyncio.Task[None]] = set()
        self._next_msg_id = 600000

    @property
    def ws_url(self) -> str:
        assert self._server is not None and self._server.sockets
        host, port = self._server.sockets[0].getsockname()[:2]
        return f"ws://{host}:{port}/"

    def on_action(self, action: str, handler: ActionHandler) -> None:
        self.custom_handlers[action] = handler

    async def start_ws_server(self, host: str = "127.0.0.1", port: int = 0) -> str:
        self._server = await ws_server.serve(
            self._handle_ws_connection,
            host,
            port,
            compression=None,
            process_request=self._process_request,
        )
        return self.ws_url

    async def connect_reverse_ws(
        self,
        url: str,
        *,
        token: str | None = None,
        role: str = "Universal",
    ) -> ws_client.ClientConnection:
        effective_token = self.access_token if token is None else token
        headers: dict[str, str] = {
            "X-Self-ID": str(self.self_id),
            "X-Client-Role": role,
        }
        if effective_token:
            headers["Authorization"] = f"Bearer {effective_token}"

        ws = await ws_client.connect(
            url,
            compression=None,
            additional_headers=headers,
            proxy=None,
        )
        self._connections.add(ws)
        task = asyncio.create_task(self._serve_socket(ws, role=role.lower()))
        self._reverse_tasks.add(task)
        task.add_done_callback(self._reverse_tasks.discard)
        return ws

    async def drop_all_connections(self, code: int = 1012, reason: str = "Restarting") -> None:
        conns = list(self._connections)
        for ws in conns:
            try:
                await ws.close(code, reason)
            except Exception:
                pass

    async def stop_ws_server_only(self) -> None:
        await self.drop_all_connections()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def close(self) -> None:
        await self.stop_ws_server_only()
        for t in list(self._reverse_tasks):
            t.cancel()
        if self._reverse_tasks:
            await asyncio.gather(*self._reverse_tasks, return_exceptions=True)

    async def push_event(self, event: dict[str, Any]) -> None:
        payload = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
        for ws in list(self._connections):
            try:
                await ws.send(payload)
            except Exception:
                pass

    async def push_heartbeat(self, interval_ms: int = 15000) -> None:
        await self.push_event(
            {
                "time": int(time.time()),
                "self_id": self.self_id,
                "post_type": "meta_event",
                "meta_event_type": "heartbeat",
                "status": {"online": self.online, "good": self.good},
                "interval": interval_ms,
                "wechat": {"platform": "wechat"},
            }
        )

    async def push_lifecycle(self, sub_type: str) -> None:
        await self.push_event(
            {
                "time": int(time.time()),
                "self_id": self.self_id,
                "post_type": "meta_event",
                "meta_event_type": "lifecycle",
                "sub_type": sub_type,
                "wechat": {"platform": "wechat"},
            }
        )

    def _process_request(
        self,
        connection: ws_server.ServerConnection,
        request: Request,
    ) -> Response | None:
        if not self.access_token:
            return None
        auth = request.headers.get("Authorization", "")
        if auth == f"Bearer {self.access_token}":
            return None
        query_tokens = parse_qs(urlsplit(request.path).query).get("access_token", [])
        if not auth and query_tokens == [self.access_token]:
            return None
        return connection.respond(HTTPStatus.UNAUTHORIZED, "Unauthorized")

    async def _handle_ws_connection(self, ws: ws_server.ServerConnection) -> None:
        self._connections.add(ws)
        try:
            await self._serve_socket(ws, role="universal")
        finally:
            self._connections.discard(ws)

    async def _serve_socket(
        self,
        ws: ws_server.ServerConnection | ws_client.ClientConnection,
        *,
        role: str,
    ) -> None:
        try:
            if self.send_connect_lifecycle and role != "api":
                await ws.send(
                    json.dumps(
                        {
                            "time": int(time.time()),
                            "self_id": self.self_id,
                            "post_type": "meta_event",
                            "meta_event_type": "lifecycle",
                            "sub_type": "connect",
                        }
                    )
                )
            async for raw in ws:
                if role == "event":
                    continue
                req = json.loads(raw if isinstance(raw, str) else raw.decode("utf-8"))
                # Spawn task per action so concurrent echo-matching & out-of-order replies work
                asyncio.create_task(self._dispatch_and_reply(ws, req))
        except ConnectionClosed:
            return
        finally:
            self._connections.discard(ws)

    async def _dispatch_and_reply(
        self,
        ws: ws_server.ServerConnection | ws_client.ClientConnection,
        req: dict[str, Any],
    ) -> None:
        action = str(req.get("action") or "")
        params = dict(req.get("params") or {})
        echo = req.get("echo")
        self.recorded_actions.append(RecordedAction(action=action, params=params, echo=echo))

        handler = self.custom_handlers.get(action)
        if handler is not None:
            res = handler(action, params)
            if asyncio.iscoroutine(res) or isinstance(res, Awaitable):
                envelope = await res  # type: ignore[misc]
            else:
                envelope = res
            if echo is not None and "echo" not in envelope:
                envelope = {**envelope, "echo": echo}
        else:
            envelope = self._default_dispatch(action, params, echo)

        try:
            await ws.send(json.dumps(envelope, separators=(",", ":"), ensure_ascii=False))
        except Exception:
            pass

    def _default_dispatch(
        self, action: str, params: dict[str, Any], echo: Any
    ) -> dict[str, Any]:
        if action == "get_version_info":
            return ok_response(
                {
                    "app_name": self.app_name,
                    "app_version": self.app_version,
                    "protocol_version": "v11",
                    "platform": self.platform,
                },
                echo=echo,
            )
        if action == "get_status":
            return ok_response({"online": self.online, "good": self.good}, echo=echo)
        if action == "get_login_info":
            return ok_response(
                {
                    "user_id": self.self_id,
                    "nickname": "Fixture Bot",
                    "wechat": {"platform": "wechat", "user": self.self_wxid},
                },
                echo=echo,
            )
        if action in ("send_private_msg", "send_group_msg", "send_msg", "wechat_send_share"):
            self._next_msg_id += 1
            mid = self._next_msg_id
            return ok_response(
                {"message_id": mid, "wechat_message_ids": [mid]},
                echo=echo,
            )
        if action == "wechat_resolve_id":
            kind = params.get("kind")
            table = (
                self.id_map_user
                if kind == "user"
                else self.id_map_group
                if kind == "group"
                else self.id_map_message
            )
            if "wechat_id" in params:
                wx = str(params["wechat_id"])
                if wx not in table:
                    return failed_response(1404, message="unknown_id", wording="unknown_id", echo=echo)
                return ok_response({"id": table[wx], "wechat_id": wx, "kind": kind}, echo=echo)
            num = int(params.get("id", 0))
            for wx, mapped in table.items():
                if mapped == num:
                    return ok_response({"id": num, "wechat_id": wx, "kind": kind}, echo=echo)
            return failed_response(1404, message="unknown_id", wording="unknown_id", echo=echo)
        if action == "wechat_get_capabilities":
            return ok_response(
                {
                    "platform": "wechat",
                    "actions": [
                        "get_version_info",
                        "get_status",
                        "get_login_info",
                        "send_private_msg",
                        "send_group_msg",
                        "send_msg",
                        "get_msg",
                        "get_image",
                        "get_record",
                        "get_file",
                        "wechat_resolve_id",
                        "wechat_get_send_status",
                        "wechat_get_capabilities",
                    ],
                    "segments": ["text", "at", "reply", "image", "record", "video", "file", "share"],
                    "unsupported_actions": ["send_poke", "set_group_ban", "send_group_forward_msg"],
                    "media": {
                        "image": True,
                        "record": True,
                        "video": True,
                        "file": True,
                        "upload_max_bytes": 26214400,
                        "send_max_bytes": {"image": 10485760, "file": 104857600},
                    },
                },
                echo=echo,
            )
        return failed_response(1404, message="unsupported_action", wording="unsupported_action", echo=echo)


@dataclass
class MediaRouteReply:
    status: int = 200
    body: bytes = b""
    headers: dict[str, str] = field(default_factory=dict)


class FakeMediaServer:
    """Minimal in-process asyncio HTTP server simulating SolWind's `/media/:token` proxy."""

    def __init__(self) -> None:
        self.routes: dict[str, list[MediaRouteReply] | MediaRouteReply] = {}
        self.requests: list[str] = []
        self._server: asyncio.AbstractServer | None = None

    @property
    def base_url(self) -> str:
        assert self._server is not None and self._server.sockets
        host, port = self._server.sockets[0].getsockname()[:2]
        return f"http://{host}:{port}"

    async def start(self) -> str:
        self._server = await asyncio.start_server(self._handle_client, "127.0.0.1", 0)
        return self.base_url

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    def set_route(self, path: str, reply: MediaRouteReply | list[MediaRouteReply]) -> str:
        self.routes[path] = reply
        return f"{self.base_url}{path}"

    async def _handle_client(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            req_line = await reader.readline()
            if not req_line:
                return
            parts = req_line.decode("latin-1").strip().split(" ")
            path = parts[1] if len(parts) >= 2 else "/"
            while True:
                hdr = await reader.readline()
                if not hdr or hdr in (b"\r\n", b"\n"):
                    break

            self.requests.append(path)
            configured = self.routes.get(path)
            if configured is None:
                reply = MediaRouteReply(
                    status=404,
                    body=b'{"error":{"code":"not_found","wording":"media not found"}}',
                    headers={"Content-Type": "application/json"},
                )
            elif isinstance(configured, list):
                reply = configured.pop(0) if len(configured) > 1 else configured[0]
            else:
                reply = configured

            reason = HTTPStatus(reply.status).phrase
            headers = {
                "Content-Length": str(len(reply.body)),
                "Connection": "close",
                **reply.headers,
            }
            head_lines = [f"HTTP/1.1 {reply.status} {reason}\r\n"]
            for k, v in headers.items():
                head_lines.append(f"{k}: {v}\r\n")
            head_lines.append("\r\n")
            writer.write("".join(head_lines).encode("latin-1") + reply.body)
            await writer.drain()
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
