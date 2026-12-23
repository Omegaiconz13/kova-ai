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


# --------------------------------------------------------------------------- #
# Findings 8-13: Weixin state, media, AES, and send retry safety
# --------------------------------------------------------------------------- #


def test_weixin_save_state_is_atomic_and_private(tmp_path: Path) -> None:
    from src.channels.weixin import WeixinChannel

    channel = WeixinChannel({"state_dir": str(tmp_path)}, bus=None)
    channel._token = "tok"
    channel._get_updates_buf = "buf"
    channel._context_tokens = {"u": "ctx"}

    channel._save_state()

    state_file = tmp_path / "account.json"
    assert state_file.exists()
    assert stat.S_IMODE(state_file.stat().st_mode) == 0o600
    data = json.loads(state_file.read_text(encoding="utf-8"))
    assert data["token"] == "tok"
    assert data["context_tokens"] == {"u": "ctx"}
    assert list(tmp_path.glob("*.tmp")) == []


def test_weixin_save_state_propagates_errors_without_corrupting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    channel = WeixinChannel({"state_dir": str(tmp_path)}, bus=None)
    channel._token = "old"
    channel._save_state()
    state_file = tmp_path / "account.json"

    def fail_replace(src: Any, dst: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(weixin_mod.os, "replace", fail_replace)
    channel._token = "new"
    with pytest.raises(OSError, match="disk full"):
        channel._save_state()

    assert json.loads(state_file.read_text(encoding="utf-8"))["token"] == "old"
    assert list(tmp_path.glob("*.tmp")) == []


def test_weixin_start_loads_state_even_with_config_token(tmp_path: Path) -> None:
    from src.channels.weixin import WeixinChannel

    (tmp_path / "account.json").write_text(
        json.dumps(
            {
                "token": "saved-token",
                "get_updates_buf": "buf-1",
                "context_tokens": {"u1": "ctx-1"},
                "base_url": "https://custom.example",
            }
        ),
        encoding="utf-8",
    )
    channel = WeixinChannel(
        {"token": "config-token", "state_dir": str(tmp_path)}, bus=None
    )

    async def fake_poll_once() -> None:
        channel._running = False

    async def fail_qr_login() -> bool:
        raise AssertionError("QR login must not run when config.token is set")

    channel._poll_once = fake_poll_once  # type: ignore[method-assign]
    channel._qr_login = fail_qr_login  # type: ignore[method-assign]

    async def scenario() -> None:
        await channel.start()
        assert channel._token == "config-token"
        assert channel._get_updates_buf == "buf-1"
        assert channel._context_tokens == {"u1": "ctx-1"}
        assert channel.config.base_url == "https://custom.example"
        if channel._client is not None:
            await channel._client.aclose()
            channel._client = None

    asyncio.run(scenario())


class _MediaResponse:
    def __init__(
        self,
        content: bytes,
        *,
        status_code: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.content = content
        self.status_code = status_code
        self.headers = headers or {}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class _MediaClient:
    def __init__(self, response: _MediaResponse) -> None:
        self.response = response
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def get(self, url: str, **kwargs: Any) -> _MediaResponse:
        self.calls.append((url, kwargs))
        return self.response


def test_weixin_media_rejects_private_full_url(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    monkeypatch.setattr(weixin_mod, "get_media_dir", lambda name: tmp_path)
    channel = WeixinChannel({}, bus=None)
    client = _MediaClient(_MediaResponse(b"secret"))
    channel._client = client  # type: ignore[assignment]

    result = asyncio.run(
        channel._download_media_item(
            {"media": {"full_url": "http://127.0.0.1/secret"}}, "image"
        )
    )

    assert result is None
    assert client.calls == []
    assert list(tmp_path.iterdir()) == []


def test_weixin_media_rejects_redirects_and_caps_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    monkeypatch.setattr(weixin_mod, "get_media_dir", lambda name: tmp_path)
    monkeypatch.setattr(weixin_mod, "WEIXIN_MAX_MEDIA_BYTES", 4, raising=False)
    channel = WeixinChannel({}, bus=None)

    redirect_client = _MediaClient(_MediaResponse(b"x", status_code=302))
    channel._client = redirect_client  # type: ignore[assignment]
    assert asyncio.run(
        channel._download_media_item(
            {"media": {"full_url": "https://8.8.8.8/redirect"}}, "image"
        )
    ) is None
    assert redirect_client.calls[0][1].get("follow_redirects") is False

    big_client = _MediaClient(_MediaResponse(b"12345"))
    channel._client = big_client  # type: ignore[assignment]
    assert asyncio.run(
        channel._download_media_item(
            {"media": {"full_url": "https://8.8.8.8/big"}}, "image"
        )
    ) is None

    declared_client = _MediaClient(
        _MediaResponse(b"x", headers={"content-length": "100"})
    )
    channel._client = declared_client  # type: ignore[assignment]
    assert asyncio.run(
        channel._download_media_item(
            {"media": {"full_url": "https://8.8.8.8/declared"}}, "image"
        )
    ) is None
    assert list(tmp_path.iterdir()) == []


def test_weixin_quoted_media_fallback_runs_after_top_level_failure() -> None:
    from src.channels.weixin import ITEM_IMAGE, ITEM_TEXT, WeixinChannel

    channel = WeixinChannel({}, bus=None)
    channel.is_allowed = lambda sender_id: True  # type: ignore[method-assign]

    async def noop(*args: Any, **kwargs: Any) -> None:
        return None

    channel._start_typing = noop  # type: ignore[method-assign]
    handled: list[dict[str, Any]] = []

    async def fake_handle_message(**kwargs: Any) -> None:
        handled.append(kwargs)

    channel._handle_message = fake_handle_message  # type: ignore[method-assign]

    async def fake_download(typed_item: dict, media_type: str, filename: str | None = None):
        media = typed_item.get("media") or {}
        if media.get("encrypt_query_param") == "top":
            return None
        if media.get("encrypt_query_param") == "quoted":
            return "/tmp/quoted.jpg"
        return None

    channel._download_media_item = fake_download  # type: ignore[method-assign]

    asyncio.run(
        channel._process_message(
            {
                "message_type": 1,
                "message_id": "m-quoted",
                "from_user_id": "u1",
                "item_list": [
                    {
                        "type": ITEM_IMAGE,
                        "image_item": {"media": {"encrypt_query_param": "top"}},
                    },
                    {
                        "type": ITEM_TEXT,
                        "text_item": {"text": "what is this?"},
                        "ref_msg": {
                            "message_item": {
                                "type": ITEM_IMAGE,
                                "image_item": {
                                    "media": {"encrypt_query_param": "quoted"}
                                },
                            }
                        },
                    },
                ],
            }
        )
    )

    assert len(handled) == 1
    assert handled[0]["media"] == ["/tmp/quoted.jpg"]
    assert "[Image: source: /tmp/quoted.jpg]" in handled[0]["content"]


def test_weixin_aes_helpers_fail_closed() -> None:
    import base64

    import src.channels.weixin as weixin_mod

    valid_key = base64.b64encode(b"0123456789abcdef").decode()
    with pytest.raises(Exception):
        weixin_mod._encrypt_aes_ecb(b"data", "not-a-valid-key")
    with pytest.raises(Exception):
        weixin_mod._decrypt_aes_ecb(b"data", "not-a-valid-key")

    real_import = builtins.__import__

    def no_crypto(name: str, *args: Any, **kwargs: Any) -> Any:
        if name.startswith("Crypto") or name.startswith("cryptography"):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    original_import = builtins.__import__
    builtins.__import__ = no_crypto
    try:
        with pytest.raises(RuntimeError):
            weixin_mod._encrypt_aes_ecb(b"data", valid_key)
        with pytest.raises(RuntimeError):
            weixin_mod._decrypt_aes_ecb(b"data", valid_key)
    finally:
        builtins.__import__ = original_import


def test_weixin_receive_and_send_paths_do_not_fail_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    monkeypatch.setattr(weixin_mod, "get_media_dir", lambda name: tmp_path)
    channel = WeixinChannel({}, bus=None)
    channel._client = _MediaClient(_MediaResponse(b"ciphertext"))  # type: ignore[assignment]

    result = asyncio.run(
        channel._download_media_item(
            {
                "media": {
                    "full_url": "https://8.8.8.8/file",
                    "aes_key": "not-a-valid-key",
                }
            },
            "image",
        )
    )
    assert result is None
    assert list(tmp_path.iterdir()) == []

    media_file = tmp_path / "pic.png"
    media_file.write_bytes(b"plaintext")
    posted: list[str] = []

    class _PostClient:
        async def post(self, url: str, **kwargs: Any) -> Any:
            posted.append(url)
            raise AssertionError("plaintext must not be uploaded")

    async def fake_api_post(endpoint: str, body: dict[str, Any]) -> dict[str, Any]:
        return {"upload_full_url": "https://8.8.8.8/upload"}

    channel._client = _PostClient()  # type: ignore[assignment]
    channel._api_post = fake_api_post  # type: ignore[method-assign]

    real_import = builtins.__import__

    def no_crypto(name: str, *args: Any, **kwargs: Any) -> Any:
        if name.startswith("Crypto") or name.startswith("cryptography"):
            raise ImportError(name)
        return real_import(name, *args, **kwargs)

    builtins.__import__ = no_crypto
    try:
        with pytest.raises(RuntimeError):
            asyncio.run(channel._send_media_file("chat", str(media_file), "ctx"))
    finally:
        builtins.__import__ = real_import
    assert posted == []


def test_weixin_retry_does_not_resend_delivered_chunks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    monkeypatch.setattr(weixin_mod, "WEIXIN_MAX_MESSAGE_LEN", 5)
    channel = WeixinChannel({}, bus=None)
    channel._client = object()  # type: ignore[assignment]
    channel._token = "tok"
    channel._context_tokens = {"chat": "ctx"}

    async def noop(*args: Any, **kwargs: Any) -> None:
        return None

    async def refresh(chat_id: str, token: str) -> str:
        return token

    async def no_ticket(chat_id: str, token: str = "") -> str:
        return ""

    channel._flush_tool_hints = noop  # type: ignore[method-assign]
    channel._stop_typing = noop  # type: ignore[method-assign]
    channel._refresh_context_token_if_stale = refresh  # type: ignore[method-assign]
    channel._get_typing_ticket = no_ticket  # type: ignore[method-assign]

    sent: list[str] = []
    failed_once = False

    async def fake_send_text(chat_id: str, text: str, ctx: str) -> None:
        nonlocal failed_once
        if text == "bbbb" and not failed_once:
            failed_once = True
            raise RuntimeError("network blip")
        sent.append(text)

    channel._send_text = fake_send_text  # type: ignore[method-assign]
    msg = OutboundMessage(channel="weixin", chat_id="chat", content="aaaa\nbbbb\ncccc")

    with pytest.raises(RuntimeError):
        asyncio.run(channel.send(msg))
    asyncio.run(channel.send(msg))

    assert sent == ["aaaa", "bbbb", "cccc"]


# --------------------------------------------------------------------------- #
# Findings 14-17: WhatsApp media failure, Signal mention/path, Napcat file
# --------------------------------------------------------------------------- #


def _whatsapp_event(*, text: str = "look at this") -> Any:
    image = SimpleNamespace(mimetype="image/jpeg", fileName="pic.jpg", caption="")
    message = SimpleNamespace(
        imageMessage=image,
        videoMessage=None,
        audioMessage=None,
        documentMessage=None,
        stickerMessage=None,
        conversation=text,
        extendedTextMessage=None,
    )
    source = SimpleNamespace(
        IsFromMe=False,
        Chat="123@s.whatsapp.net",
        IsGroup=False,
        Sender="123@s.whatsapp.net",
        SenderAlt=None,
    )
    info = SimpleNamespace(MessageSource=source, Timestamp=0, ID="msg1")
    return SimpleNamespace(Info=info, Message=message)


@pytest.mark.parametrize("text", ["look at this", ""])
def test_whatsapp_media_download_failure_keeps_text(text: str) -> None:
    from src.channels.whatsapp import WhatsAppChannel

    channel = WhatsAppChannel({}, bus=None)
    channel.is_allowed = lambda sender_id: True  # type: ignore[method-assign]

    async def failing_download(client: Any, event: Any, media: Any) -> str:
        raise RuntimeError("download failed")

    channel._download_media = failing_download  # type: ignore[method-assign]
    handled: list[dict[str, Any]] = []

    async def fake_handle_message(**kwargs: Any) -> None:
        handled.append(kwargs)

    channel._handle_message = fake_handle_message  # type: ignore[method-assign]

    asyncio.run(channel._handle_neonize_message(None, _whatsapp_event(text=text)))

    assert len(handled) == 1
    assert handled[0]["media"] == []
    assert "[image: download failed]" in handled[0]["content"]
    if text:
        assert text in handled[0]["content"]


def test_signal_group_mention_fallback_uses_token_boundaries() -> None:
    from src.channels.signal import SignalChannel, SignalConfig

    channel = SignalChannel(
        SignalConfig(enabled=True, phone_number="+15551234567"), bus=None
    )

    assert channel._should_respond_in_group("call +15551234567 now", []) is True
    assert channel._should_respond_in_group("call 15551234567 now", []) is True
    assert channel._should_respond_in_group("my number is 155512345678", []) is False
    assert channel._should_respond_in_group("ref 915551234567", []) is False
    assert channel._should_respond_in_group("id x15551234567", []) is False


def test_signal_attachment_id_cannot_escape_attachments_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.signal as signal_mod
    from src.channels.signal import SignalChannel, SignalConfig

    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path), raising=False)
    attachments_dir = tmp_path / "signal-cli-attachments"
    attachments_dir.mkdir()
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    monkeypatch.setattr(signal_mod, "get_media_dir", lambda name: media_dir)
    secret = tmp_path / "secret.txt"
    secret.write_bytes(b"TOP SECRET")
    (attachments_dir / "link.txt").symlink_to(secret)

    channel = SignalChannel(
        SignalConfig(
            enabled=True,
            phone_number="+15551234567",
            attachments_dir=str(attachments_dir),
        ),
        bus=None,
    )

    for attachment_id in ("../../secret.txt", "link.txt"):
        content, media_paths = channel._assemble_inbound_content(
            sender_name="Alice",
            sender_number="+15559876543",
            message_text="hi",
            attachments=[
                {
                    "id": attachment_id,
                    "filename": "secret.txt",
                    "contentType": "text/plain",
                }
            ],
            mentions=[],
            is_group_message=False,
            chat_id="+15559876543",
        )
        assert media_paths == []
        assert "TOP SECRET" not in content
        assert list(media_dir.iterdir()) == []


@pytest.mark.parametrize("filename_hint", [12345, {"name": "x.png"}, ["x.png"]])
def test_napcat_non_string_file_field_does_not_drop_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, filename_hint: Any
) -> None:
    pytest.importorskip("aiohttp")
    pytest.importorskip("websockets")
    import src.channels.napcat as napcat_mod
    from src.channels.napcat import NapcatChannel, NapcatConfig

    monkeypatch.setattr(napcat_mod, "validate_url_target", lambda url, **kwargs: (True, ""))
    channel = NapcatChannel(NapcatConfig(enabled=True), bus=None)
    channel._media_root = tmp_path
    received: list[dict[str, Any]] = []

    async def fake_handle_message(**kwargs: Any) -> None:
        received.append(kwargs)

    channel._handle_message = fake_handle_message  # type: ignore[method-assign]

    async def stream(size: int):
        yield b"image"

    class Response:
        status = 200
        content = SimpleNamespace(iter_chunked=stream)

        async def __aenter__(self) -> "Response":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

    channel._http = SimpleNamespace(get=lambda *a, **k: Response())  # type: ignore[assignment]
    event = {
        "message_id": 1,
        "message_type": "private",
        "user_id": 12345,
        "message": [
            {"type": "text", "data": {"text": "hello with a pic"}},
            {
                "type": "image",
                "data": {
                    "url": "http://example.com/x.png",
                    "file_size": 5,
                    "file": filename_hint,
                },
            },
        ],
        "sender": {"nickname": "tester"},
    }

    asyncio.run(channel._on_message(event))

    assert len(received) == 1
    assert received[0]["content"] == "hello with a pic"
    path = Path(received[0]["media"][0])
    assert path.parent == tmp_path
    assert path.suffix == ".jpg"
    assert path.read_bytes() == b"image"
