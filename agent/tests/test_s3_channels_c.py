"""Regression tests for S3 channels C review findings.

Covers channel config boolean parsing + degraded reset safety, WebSocket
handshake/auth/fan-out/ownership hardening, Weixin state/media/AES/send
robustness, WhatsApp/Signal/Napcat inbound handling, and runtime/pairing/
progress/URL-guard edge cases.
"""

from __future__ import annotations

import asyncio
import builtins
import json
import os
import stat
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

import api_server
from src.api import channels_config_routes as routes
from src.api import state as api_state
from src.channels import email_probe
from src.channels.bus.events import InboundMessage, OutboundMessage
from src.channels.bus.queue import MessageBus
from src.channels.manager import ChannelManager
from src.channels.registry import inspect_channels
from src.channels.websocket import WebSocketChannel, WebSocketConfig
from src.channelsui.gateway_services import build_gateway_services


# --------------------------------------------------------------------------- #
# Shared helpers
# --------------------------------------------------------------------------- #


@pytest.fixture(autouse=True)
def _fresh_locks():
    routes._channel_locks.clear()
    routes._runtime_lock = asyncio.Lock()
    yield
    routes._channel_locks.clear()
    routes._runtime_lock = asyncio.Lock()


class _FakeManager:
    def __init__(self, *, fail: bool = False) -> None:
        self._fail = fail
        self.reload_calls: list[tuple[str, dict | None]] = []

    async def reload_channel(self, name: str, section: dict | None) -> dict[str, Any]:
        if self._fail:
            raise RuntimeError("reload boom via https://user:pw@ding.example.com")
        self.reload_calls.append((name, section))
        return {"loaded": bool(section and section.get("enabled"))}


class _FakeRuntime:
    def __init__(self, *, running: bool, manager: Any = None) -> None:
        self._running = running
        self.manager = manager if manager is not None else _FakeManager()
        self.start_calls: list[bool] = []
        self.stop_calls: list[bool] = []

    def status(self) -> dict[str, Any]:
        return {"running": self._running, "channels": {}}

    async def start(self, *, start_manager: bool = True) -> None:
        self.start_calls.append(start_manager)

    async def stop(self) -> None:
        self.stop_calls.append(True)
        self._running = False


def _email_section(**overrides: Any) -> dict[str, Any]:
    section: dict[str, Any] = {
        "enabled": False,
        "imap_host": "imap.example.com",
        "imap_username": "bot@example.com",
        "imap_password": "email-imap-password-987654321",
        "smtp_host": "smtp.example.com",
        "smtp_username": "sender@example.com",
        "smtp_password": "email-smtp-password-123456789",
    }
    section.update(overrides)
    return section


def _client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    channels: dict[str, Any] | None = None,
    runtime: Any = None,
) -> tuple[TestClient, Path]:
    config_path = tmp_path / "agent.json"
    config_path.write_text(
        json.dumps({"channels": channels or {}}), encoding="utf-8"
    )
    monkeypatch.setenv("VIBE_TRADING_HOME", str(tmp_path))
    monkeypatch.setattr(api_server, "_channel_runtime", runtime)
    monkeypatch.setattr(api_server, "_channel_bus", None)
    monkeypatch.setattr(api_server, "_channel_manager", None)
    monkeypatch.setattr(api_server, "_get_session_service", lambda: object())
    return TestClient(api_server.app, client=("127.0.0.1", 50000)), config_path


class _Conn:
    def __init__(self, *, fail_send: bool = False) -> None:
        self.frames: list[dict[str, Any]] = []
        self.responses: list[tuple[int, str]] = []
        self.fail_send = fail_send

    async def send(self, raw: str) -> None:
        if self.fail_send:
            raise RuntimeError("subscriber send failed")
        self.frames.append(json.loads(raw))

    def respond(self, status: int, body: str) -> int:
        self.responses.append((status, body))
        return status


def _ws_channel(tmp_path: Path, **config: Any) -> WebSocketChannel:
    gateway = build_gateway_services(workspace_path=tmp_path)
    return WebSocketChannel(config, MessageBus(), gateway=gateway)


# --------------------------------------------------------------------------- #
# Finding 1: boolean parsing + degraded reset must not leak live adapters
# --------------------------------------------------------------------------- #


def test_enabled_string_false_is_not_truthy_in_registry_and_manager() -> None:
    statuses = inspect_channels({"websocket": {"enabled": "false"}})
    assert statuses["websocket"]["enabled"] is False
    assert ChannelManager._section_enabled({"enabled": "false"}) is False

    manager = ChannelManager(
        {"websocket": {"enabled": "false", "host": "127.0.0.1", "port": 0}},
        MessageBus(),
    )
    assert "websocket" not in manager.channels


def test_put_enabled_string_false_persists_boolean_false(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, path = _client(
        tmp_path, monkeypatch, channels={"email": _email_section(enabled=True)}
    )

    response = client.put(
        "/channels/config/email", json={"config": {"enabled": "false"}}
    )

    assert response.status_code == 200
    on_disk = json.loads(path.read_text(encoding="utf-8"))["channels"]["email"]
    assert on_disk["enabled"] is False


def test_stored_enabled_string_false_cannot_bypass_enable_probe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, path = _client(
        tmp_path,
        monkeypatch,
        channels={"email": _email_section(enabled="false")},
    )
    before = path.read_bytes()

    async def failing_probe(config: Any) -> dict[str, Any]:
        return {
            "ok": False,
            "code": "invalid_credentials",
            "detail": "imap: login failed",
            "sdk_available": True,
        }

    monkeypatch.setattr(email_probe, "test_connection", failing_probe)

    response = client.put("/channels/config/email", json={"config": {"enabled": True}})

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_credentials"
    assert path.read_bytes() == before


def test_degraded_reset_does_not_rebuild_after_wedged_stop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class WedgedStopRuntime(_FakeRuntime):
        async def stop(self) -> None:
            raise RuntimeError("wedged stop")

    runtime = WedgedStopRuntime(running=True, manager=_FakeManager(fail=True))
    client, _ = _client(
        tmp_path,
        monkeypatch,
        channels={"email": _email_section()},
        runtime=runtime,
    )
    new_runtime = _FakeRuntime(running=False)
    monkeypatch.setattr(api_server, "_get_channel_runtime", lambda: new_runtime)

    response = client.put(
        "/channels/config/email", json={"config": {"imap_host": "imap2.example.com"}}
    )

    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == "reset_failed"
    assert "reload boom" in detail["message"]
    assert "pw" not in detail["message"]
    # The old runtime stays referenced (not leaked) and no fresh runtime starts.
    assert api_server._channel_runtime is runtime
    assert new_runtime.start_calls == []


# --------------------------------------------------------------------------- #
# Finding 2: wildcard bind host spellings require auth
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "host", ["0.0.0.0", "::", "::0", "0:0:0:0:0:0:0:0", "", "  "]
)
def test_wildcard_host_spellings_require_auth(host: str) -> None:
    with pytest.raises(ValidationError):
        WebSocketConfig(host=host)
    assert WebSocketConfig(host=host, token="secret").host == host


# --------------------------------------------------------------------------- #
# Finding 3: token_issue_path requires token_issue_secret
# --------------------------------------------------------------------------- #


def test_token_issue_path_requires_secret() -> None:
    with pytest.raises(ValidationError):
        WebSocketConfig(token_issue_path="/issue")
    with pytest.raises(ValidationError):
        WebSocketConfig(token_issue_path="/issue", token="static")
    assert WebSocketConfig(
        token_issue_path="/issue", token_issue_secret="issue-secret"
    ).token_issue_path == "/issue"
    assert WebSocketConfig(token_issue_path="").token_issue_path == ""


# --------------------------------------------------------------------------- #
# Finding 4: one failing subscriber must not abort fan-out
# --------------------------------------------------------------------------- #


def test_failing_subscriber_does_not_abort_fanout(tmp_path: Path) -> None:
    channel = _ws_channel(tmp_path)
    bad, good = _Conn(fail_send=True), _Conn()
    channel._attach(bad, "chat")
    channel._attach(good, "chat")

    asyncio.run(
        channel.send(
            OutboundMessage(channel="websocket", chat_id="chat", content="hello")
        )
    )

    assert good.frames == [
        {"event": "message", "chat_id": "chat", "text": "hello"}
    ]


# --------------------------------------------------------------------------- #
# Finding 5: non-ASCII tokens must not raise TypeError
# --------------------------------------------------------------------------- #


def test_non_ascii_token_returns_401_not_type_error(tmp_path: Path) -> None:
    channel = _ws_channel(tmp_path, token="sécret")
    conn = _Conn()

    result = channel._authorize_websocket_handshake(
        conn, {"token": ["sécrex"]}
    )

    assert result == 401
    assert conn.responses == [(401, "Unauthorized")]
    assert channel._authorize_websocket_handshake(
        conn, {"token": ["sécret"]}
    ) is None


def test_non_ascii_issue_secret_compares_as_bytes(tmp_path: Path) -> None:
    channel = _ws_channel(
        tmp_path, token_issue_path="/issue", token_issue_secret="sécret"
    )
    conn = _Conn()
    request = SimpleNamespace(
        path="/issue", headers={"Authorization": "Bearer sécrex"}
    )
    assert channel._issue_token_response(conn, request) == 401

    request_ok = SimpleNamespace(
        path="/issue", headers={"Authorization": "Bearer sécret"}
    )
    assert channel._issue_token_response(conn, request_ok) == 200
    assert conn.responses[-1][0] == 200


# --------------------------------------------------------------------------- #
# Finding 6: cross-origin WebSocket handshake rejected
# --------------------------------------------------------------------------- #


def _upgrade_request(origin: str | None, host: str = "127.0.0.1:8765") -> Any:
    headers = {
        "Upgrade": "websocket",
        "Connection": "Upgrade",
        "Host": host,
    }
    if origin is not None:
        headers["Origin"] = origin
    return SimpleNamespace(path="/?client_id=client", headers=headers)


def test_cross_origin_websocket_handshake_is_rejected(tmp_path: Path) -> None:
    channel = _ws_channel(
        tmp_path, host="127.0.0.1", websocket_requires_token=False
    )
    conn = _Conn()

    result = asyncio.run(
        channel._dispatch_http(conn, _upgrade_request("http://evil.example"))
    )

    assert result == 403
    assert conn.responses == [(403, "Forbidden")]


def test_same_origin_and_non_browser_handshakes_are_allowed(tmp_path: Path) -> None:
    channel = _ws_channel(
        tmp_path, host="127.0.0.1", websocket_requires_token=False
    )
    for origin in ("http://127.0.0.1:8765", None):
        conn = _Conn()
        result = asyncio.run(
            channel._dispatch_http(conn, _upgrade_request(origin))
        )
        assert result is None
        assert conn.responses == []


# --------------------------------------------------------------------------- #
# Finding 7: per-connection chat ownership + stream buffer release
# --------------------------------------------------------------------------- #


def test_chat_id_is_owned_by_creating_connection(tmp_path: Path) -> None:
    channel = _ws_channel(tmp_path, allow_from=["*"])
    owner, intruder = _Conn(), _Conn()

    async def scenario() -> None:
        await channel._dispatch_envelope(owner, "client", {"type": "new_chat"})
        attached = next(f for f in owner.frames if f["event"] == "attached")
        chat_id = attached["chat_id"]

        await channel._dispatch_envelope(
            intruder, "client", {"type": "attach", "chat_id": chat_id}
        )
        assert intruder.frames[-1]["event"] == "error"
        assert intruder.frames[-1]["detail"] == "chat_id_in_use"
        assert intruder not in channel._subs.get(chat_id, set())

        await channel.send_delta(chat_id, "private", {"_stream_id": "s"})
        assert any(f.get("text") == "private" for f in owner.frames)
        assert not any(f.get("text") == "private" for f in intruder.frames)
        assert (chat_id, "s") in channel._stream_text_buffers

        channel._cleanup_connection(owner)
        assert channel._stream_text_buffers == {}

        await channel._dispatch_envelope(
            intruder, "client", {"type": "attach", "chat_id": chat_id}
        )
        assert intruder.frames[-1]["event"] == "attached"

    asyncio.run(scenario())
