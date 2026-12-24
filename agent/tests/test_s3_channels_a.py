"""Regression tests for S3 channels-A review findings.

Covers Slack allowlist/group-sender auth and lifecycle, QQ chat_type routing,
DingTalk download path/SSRF/size and send failure handling, Mochat discovery
guard/mention delay/atomic cursor writes, WeCom/Feishu unique media names,
Feishu mention replacement/size cap/@_all/receipt override.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import sys
import time
import types
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from tests.module_os_helpers import patch_module_os
from tests.slack_stubs import install_slack_stubs

install_slack_stubs()

import src.channels.dingtalk as dingtalk_mod  # noqa: E402
import src.channels.feishu as feishu_mod  # noqa: E402
import src.channels.mochat as mochat_mod  # noqa: E402
import src.channels.slack as slack_mod  # noqa: E402
from src.channels.bus.events import OutboundMessage  # noqa: E402
from src.channels.bus.queue import MessageBus  # noqa: E402
from src.channels.dingtalk import (  # noqa: E402
    DINGTALK_MAX_REMOTE_MEDIA_BYTES,
    DingTalkChannel,
    DingTalkConfig,
)
from src.channels.feishu import FeishuChannel  # noqa: E402
from src.channels.mochat import (  # noqa: E402
    MochatChannel,
    MochatConfig,
    MochatGroupRule,
)
from src.channels.qq import QQChannel, QQConfig  # noqa: E402
from src.channels.slack import SlackChannel, SlackConfig  # noqa: E402
from src.channels.wecom import WecomChannel  # noqa: E402


class _FakeBus:
    def __init__(self) -> None:
        self.published: list = []

    async def publish_inbound(self, msg) -> None:
        self.published.append(msg)


# ---------------------------------------------------------------------------
# Slack: H6 allow_from, K12-M21 group sender auth, M53/M54 lifecycle
# ---------------------------------------------------------------------------


def test_slack_top_level_allow_from_gates_dms_and_is_allowed() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["U_OWNER"],
    )
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_OWNER", "D123", "im") is True
    assert channel._is_allowed("U_RANDOM", "D123", "im") is False
    assert channel.is_allowed("U_OWNER") is True
    assert channel.is_allowed("U_RANDOM") is False


def test_slack_group_allowlist_also_requires_sender_allowlist() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["U_OWNER"],
        group_policy="allowlist",
        group_allow_from=["C_ALLOWED"],
    )
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_OWNER", "C_ALLOWED", "channel") is True
    assert channel._is_allowed("U_RANDOM", "C_ALLOWED", "channel") is False
    assert channel._is_allowed("U_OWNER", "C_OTHER", "channel") is False


def test_slack_send_raises_when_client_not_running() -> None:
    channel = SlackChannel(
        SlackConfig(enabled=True, bot_token="xoxb-test", app_token="xapp-test"),
        MessageBus(),
    )

    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(OutboundMessage(channel="slack", chat_id="C1", content="hi"))
        )


def test_slack_failed_start_leaves_running_false(monkeypatch: pytest.MonkeyPatch) -> None:
    channel = SlackChannel(
        SlackConfig(enabled=True, bot_token="xoxb-test", app_token="xapp-test"),
        MessageBus(),
    )

    class FakeWebClient:
        def __init__(self, token: str) -> None:
            self.token = token

        async def auth_test(self) -> dict[str, str]:
            return {"user_id": "U_BOT"}

    class FakeSocketClient:
        def __init__(self, app_token: str, web_client: object) -> None:
            self.app_token = app_token
            self.web_client = web_client
            self.socket_mode_request_listeners: list = []

        async def connect(self) -> None:
            raise RuntimeError("connect failed")

        async def close(self) -> None:
            return None

    monkeypatch.setattr(slack_mod, "AsyncWebClient", FakeWebClient)
    monkeypatch.setattr(slack_mod, "SocketModeClient", FakeSocketClient)

    with pytest.raises(RuntimeError, match="connect failed"):
        asyncio.run(channel.start())

    assert channel.is_running is False


# ---------------------------------------------------------------------------
# QQ: M35 chat_type in inbound metadata and preferred by send()
# ---------------------------------------------------------------------------


def test_qq_inbound_metadata_includes_chat_type() -> None:
    channel = QQChannel(
        QQConfig(enabled=True, app_id="app", secret="sec", allow_from=["*"]),
        MessageBus(),
    )
    recorded: list[dict] = []

    async def fake_handle(**kwargs) -> None:
        recorded.append(kwargs)

    channel._handle_message = fake_handle

    group_msg = SimpleNamespace(
        id="m-group",
        content="hello group",
        group_openid="G1",
        author=SimpleNamespace(member_openid="U1"),
        attachments=[],
    )
    c2c_msg = SimpleNamespace(
        id="m-c2c",
        content="hello dm",
        author=SimpleNamespace(id="U2"),
        attachments=[],
    )

    asyncio.run(channel._on_message(group_msg, is_group=True))
    asyncio.run(channel._on_message(c2c_msg, is_group=False))

    assert recorded[0]["metadata"]["chat_type"] == "group"
    assert recorded[1]["metadata"]["chat_type"] == "c2c"


def test_qq_send_prefers_metadata_chat_type_over_cache() -> None:
    channel = QQChannel(
        QQConfig(enabled=True, app_id="app", secret="sec"),
        MessageBus(),
    )
    api = SimpleNamespace(
        post_group_message=AsyncMock(),
        post_c2c_message=AsyncMock(),
    )
    channel._client = SimpleNamespace(api=api)
    channel._chat_type_cache["G1"] = "c2c"

    asyncio.run(
        channel.send(
            OutboundMessage(
                channel="qq",
                chat_id="G1",
                content="hello",
                metadata={"chat_type": "group"},
            )
        )
    )

    api.post_group_message.assert_awaited_once()
    api.post_c2c_message.assert_not_awaited()


# ---------------------------------------------------------------------------
# DingTalk: M36 sender dir traversal, M39 send failures, M57 download safety
# ---------------------------------------------------------------------------


def _dingtalk_download_channel(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    file_bytes: bytes,
    *,
    download_url: str = "https://93.184.216.34/f",
    config: DingTalkConfig | None = None,
) -> DingTalkChannel:
    channel = object.__new__(DingTalkChannel)
    channel.logger = logging.getLogger("test.s3.dingtalk")
    channel.config = config or DingTalkConfig(
        enabled=True, client_id="cid", client_secret="sec"
    )
    channel._access_token = "test-token"
    channel._token_expiry = float("inf")

    token_response = SimpleNamespace(
        status_code=200, json=lambda: {"downloadUrl": download_url}
    )
    file_response = SimpleNamespace(status_code=200, content=file_bytes)
    http = AsyncMock()
    http.post = AsyncMock(return_value=token_response)
    http.get = AsyncMock(return_value=file_response)
    channel._http = http

    monkeypatch.setattr("src.channels.utils.get_media_dir", lambda name: tmp_path / name)
    return channel


def test_dingtalk_download_sanitizes_sender_id_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = _dingtalk_download_channel(tmp_path, monkeypatch, b"data")

    result = asyncio.run(
        channel._download_dingtalk_file("code", "a.txt", "../../escape")
    )

    assert result is not None
    result_path = Path(result).resolve()
    root = (tmp_path / "dingtalk").resolve()
    assert root in result_path.parents


def test_dingtalk_send_raises_when_token_unavailable() -> None:
    channel = DingTalkChannel(
        DingTalkConfig(enabled=True, client_id="cid", client_secret="sec"),
        MessageBus(),
    )
    channel._get_access_token = AsyncMock(return_value=None)

    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(
                OutboundMessage(channel="dingtalk", chat_id="u1", content="hello")
            )
        )


def test_dingtalk_send_raises_when_text_send_fails() -> None:
    channel = DingTalkChannel(
        DingTalkConfig(enabled=True, client_id="cid", client_secret="sec"),
        MessageBus(),
    )
    channel._get_access_token = AsyncMock(return_value="token")
    channel._send_markdown_text = AsyncMock(return_value=False)

    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(
                OutboundMessage(channel="dingtalk", chat_id="u1", content="hello")
            )
        )


def test_dingtalk_retry_after_media_transport_error_does_not_duplicate_text() -> None:
    channel = DingTalkChannel(
        DingTalkConfig(enabled=True, client_id="cid", client_secret="sec"),
        MessageBus(),
    )
    channel._get_access_token = AsyncMock(return_value="token")
    channel._send_markdown_text = AsyncMock(return_value=True)
    channel._send_media_ref = AsyncMock(
        side_effect=[httpx.TransportError("boom"), True]
    )
    msg = OutboundMessage(
        channel="dingtalk",
        chat_id="u1",
        content="hello",
        media=["/tmp/a.png"],
    )

    with pytest.raises(httpx.TransportError):
        asyncio.run(channel.send(msg))
    asyncio.run(channel.send(msg))

    assert channel._send_markdown_text.await_count == 1
    assert channel._send_media_ref.await_count == 2


def test_dingtalk_download_blocks_private_url(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = _dingtalk_download_channel(
        tmp_path,
        monkeypatch,
        b"secret",
        download_url="http://127.0.0.1/secret",
    )

    result = asyncio.run(
        channel._download_dingtalk_file("code", "a.txt", "sender1")
    )

    assert result is None
    channel._http.get.assert_not_awaited()


def test_dingtalk_download_caps_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(dingtalk_mod, "DINGTALK_MAX_REMOTE_MEDIA_BYTES", 10)
    channel = _dingtalk_download_channel(tmp_path, monkeypatch, b"x" * 11)

    result = asyncio.run(
        channel._download_dingtalk_file("code", "a.txt", "sender1")
    )

    assert result is None


def test_dingtalk_download_follows_validated_redirect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = DingTalkConfig(
        enabled=True,
        client_id="cid",
        client_secret="sec",
        allow_remote_media_redirects=True,
    )
    channel = _dingtalk_download_channel(
        tmp_path, monkeypatch, b"unused", config=config
    )
    redirect = SimpleNamespace(
        status_code=302,
        headers={"location": "/g"},
        url="https://93.184.216.34/f",
    )
    final = SimpleNamespace(
        status_code=200,
        content=b"ok",
        headers={},
        url="https://93.184.216.34/g",
    )
    channel._http.get = AsyncMock(side_effect=[redirect, final])

    result = asyncio.run(
        channel._download_dingtalk_file("code", "a.txt", "sender1")
    )

    assert result is not None
    assert Path(result).read_bytes() == b"ok"
    assert channel._http.get.await_count == 2


def test_dingtalk_download_blocks_private_redirect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    config = DingTalkConfig(
        enabled=True,
        client_id="cid",
        client_secret="sec",
        allow_remote_media_redirects=True,
    )
    channel = _dingtalk_download_channel(
        tmp_path, monkeypatch, b"unused", config=config
    )
    redirect = SimpleNamespace(
        status_code=302,
        headers={"location": "http://127.0.0.1/evil"},
        url="https://93.184.216.34/f",
    )
    channel._http.get = AsyncMock(return_value=redirect)

    result = asyncio.run(
        channel._download_dingtalk_file("code", "a.txt", "sender1")
    )

    assert result is None
    assert channel._http.get.await_count == 1


# ---------------------------------------------------------------------------
# Mochat: M37 discovery guard, M38 mention delay, L26 atomic cursor write
# ---------------------------------------------------------------------------


def test_mochat_inbox_append_does_not_discover_when_disabled() -> None:
    channel = MochatChannel(
        MochatConfig(enabled=True, claw_token="tok", allow_from=["*"]),
        _FakeBus(),
    )
    channel._refresh_sessions_directory = AsyncMock()
    channel._process_inbound_event = AsyncMock()
    payload = {
        "type": "message",
        "_id": "e1",
        "createdAt": "2026-01-01T00:00:00Z",
        "payload": {
            "converseId": "c1",
            "messageId": "m1",
            "messageAuthor": "u1",
            "messagePlainContent": "hi",
        },
    }

    asyncio.run(channel._handle_notify_inbox_append(payload))

    channel._refresh_sessions_directory.assert_not_awaited()
    channel._process_inbound_event.assert_not_awaited()


def test_mochat_inbox_append_discovers_when_enabled() -> None:
    channel = MochatChannel(
        MochatConfig(enabled=True, claw_token="tok", allow_from=["*"]),
        _FakeBus(),
    )
    channel._auto_discover_sessions = True

    async def fake_refresh(subscribe_new: bool) -> None:
        channel._session_by_converse["c1"] = "s1"

    channel._refresh_sessions_directory = AsyncMock(side_effect=fake_refresh)
    channel._process_inbound_event = AsyncMock()
    payload = {
        "type": "message",
        "_id": "e1",
        "createdAt": "2026-01-01T00:00:00Z",
        "payload": {
            "converseId": "c1",
            "messageId": "m1",
            "messageAuthor": "u1",
            "messagePlainContent": "hi",
        },
    }

    asyncio.run(channel._handle_notify_inbox_append(payload))

    channel._refresh_sessions_directory.assert_awaited_once()
    channel._process_inbound_event.assert_awaited_once()


def test_mochat_require_mention_is_enforced_in_delay_mode() -> None:
    channel = MochatChannel(
        MochatConfig(
            enabled=True,
            claw_token="tok",
            allow_from=["*"],
            agent_user_id="bot",
            groups={"g1": MochatGroupRule(require_mention=True)},
        ),
        _FakeBus(),
    )
    channel._enqueue_delayed_entry = AsyncMock()
    channel._flush_delayed_entries = AsyncMock()
    channel._dispatch_entries = AsyncMock()
    event = {
        "type": "message.add",
        "timestamp": "2026-01-01T00:00:00Z",
        "payload": {
            "messageId": "m1",
            "author": "u1",
            "content": "hello",
            "groupId": "g1",
            "converseId": "p1",
        },
    }

    asyncio.run(channel._process_inbound_event("p1", event, "panel"))

    channel._enqueue_delayed_entry.assert_not_awaited()
    channel._flush_delayed_entries.assert_not_awaited()
    channel._dispatch_entries.assert_not_awaited()


def test_mochat_cursor_save_is_atomic_on_replace_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = MochatChannel(
        MochatConfig(enabled=True, claw_token="tok"),
        _FakeBus(),
    )
    channel._state_dir = tmp_path
    channel._cursor_path = tmp_path / "session_cursors.json"
    original = '{"cursors": {"old": 1}}\n'
    channel._cursor_path.write_text(original, "utf-8")
    channel._session_cursor = {"s1": 5}

    def fail_replace(src: object, dst: object) -> None:
        raise OSError("disk full")

    patch_module_os(monkeypatch, mochat_mod, replace=fail_replace)

    asyncio.run(channel._save_session_cursors())

    assert channel._cursor_path.read_text("utf-8") == original
    assert list(tmp_path.glob("*.tmp")) == []


def test_mochat_cursor_save_uses_atomic_replace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = MochatChannel(
        MochatConfig(enabled=True, claw_token="tok"),
        _FakeBus(),
    )
    channel._state_dir = tmp_path
    channel._cursor_path = tmp_path / "session_cursors.json"
    channel._session_cursor = {"s1": 5}
    calls: list[tuple[object, object]] = []
    real_replace = os.replace

    def spy_replace(src: object, dst: object) -> None:
        calls.append((src, dst))
        real_replace(src, dst)

    patch_module_os(monkeypatch, mochat_mod, replace=spy_replace)

    asyncio.run(channel._save_session_cursors())

    assert len(calls) == 1
    assert Path(calls[0][1]) == channel._cursor_path
    assert '"s1": 5' in channel._cursor_path.read_text("utf-8")


# ---------------------------------------------------------------------------
# WeCom: M43 unique inbound media filenames
# ---------------------------------------------------------------------------


def test_wecom_inbound_media_uses_unique_filenames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = WecomChannel(
        {"enabled": True, "bot_id": "x", "secret": "y"}, bus=None
    )
    media_dir = tmp_path / "wecom"
    media_dir.mkdir()
    monkeypatch.setattr("src.channels.wecom.get_media_dir", lambda name: media_dir)
    datas = iter([b"first", b"second"])

    async def fake_download(file_url: str, aes_key: str) -> tuple[bytes, str]:
        return next(datas), "same.txt"

    channel._client = SimpleNamespace(download_file=fake_download)

    async def scenario() -> tuple[str | None, str | None]:
        first = await channel._download_and_save_media(
            "https://example.invalid/1", "key", "file", "same.txt"
        )
        second = await channel._download_and_save_media(
            "https://example.invalid/2", "key", "file", "same.txt"
        )
        return first, second

    first_path, second_path = asyncio.run(scenario())

    assert first_path is not None and second_path is not None
    assert first_path != second_path
    assert Path(first_path).read_bytes() == b"first"
    assert Path(second_path).read_bytes() == b"second"


# ---------------------------------------------------------------------------
# Feishu: M44 unique/offloaded media, M45 mention replacement, L28 receipt,
# K12-low size cap and @_all
# ---------------------------------------------------------------------------


def _install_fake_lark_resource(monkeypatch: pytest.MonkeyPatch, response: object) -> None:
    class _Builder:
        def message_id(self, value: str) -> "_Builder":
            return self

        def file_key(self, value: str) -> "_Builder":
            return self

        def type(self, value: str) -> "_Builder":
            return self

        def build(self) -> SimpleNamespace:
            return SimpleNamespace()

    class _Request:
        @staticmethod
        def builder() -> _Builder:
            return _Builder()

    mod = types.ModuleType("lark_oapi.api.im.v1")
    mod.GetMessageResourceRequest = _Request
    for name in ("lark_oapi", "lark_oapi.api", "lark_oapi.api.im"):
        parent = types.ModuleType(name)
        parent.__path__ = []  # type: ignore[attr-defined]
        monkeypatch.setitem(sys.modules, name, parent)
    monkeypatch.setitem(sys.modules, "lark_oapi.api.im.v1", mod)


def test_feishu_inbound_media_uses_unique_filenames(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = FeishuChannel({}, bus=None)
    media_dir = tmp_path / "feishu"
    media_dir.mkdir()
    monkeypatch.setattr(feishu_mod, "get_media_dir", lambda name: media_dir)
    datas = iter([b"first", b"second"])

    def fake_download(
        message_id: str, file_key: str, resource_type: str = "file"
    ) -> tuple[bytes, str]:
        return next(datas), "same.txt"

    channel._download_file_sync = fake_download

    async def scenario() -> tuple[str | None, str | None]:
        first, _ = await channel._download_and_save_media(
            "file", {"file_key": "fk"}, "om_1"
        )
        second, _ = await channel._download_and_save_media(
            "file", {"file_key": "fk"}, "om_1"
        )
        return first, second

    first_path, second_path = asyncio.run(scenario())

    assert first_path is not None and second_path is not None
    assert first_path != second_path
    assert Path(first_path).read_bytes() == b"first"
    assert Path(second_path).read_bytes() == b"second"


def test_feishu_inbound_media_write_does_not_block_event_loop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    channel = FeishuChannel({}, bus=None)
    media_dir = tmp_path / "feishu"
    media_dir.mkdir()
    monkeypatch.setattr(feishu_mod, "get_media_dir", lambda name: media_dir)
    channel._download_file_sync = lambda *args, **kwargs: (b"data", "same.txt")

    original_write = getattr(FeishuChannel, "_write_unique_media_file", None)

    def slow_write(media_dir_arg: Path, filename: str, data: bytes) -> Path:
        time.sleep(0.2)
        assert original_write is not None
        return original_write(media_dir_arg, filename, data)

    monkeypatch.setattr(
        FeishuChannel,
        "_write_unique_media_file",
        staticmethod(slow_write),
        raising=False,
    )
    real_write_bytes = Path.write_bytes

    def slow_write_bytes(self: Path, data: bytes) -> int:
        time.sleep(0.2)
        return real_write_bytes(self, data)

    monkeypatch.setattr(Path, "write_bytes", slow_write_bytes)

    async def scenario() -> int:
        ticks = 0
        stop = False

        async def ticker() -> None:
            nonlocal ticks
            while not stop:
                ticks += 1
                await asyncio.sleep(0.01)

        task = asyncio.create_task(ticker())
        await channel._download_and_save_media("file", {"file_key": "fk"}, "om_1")
        stop = True
        await task
        return ticks

    ticks = asyncio.run(scenario())

    assert ticks >= 5


def test_feishu_resolve_mentions_handles_backslashes_in_display_name() -> None:
    mention = SimpleNamespace(
        key="@_user_1",
        id=SimpleNamespace(open_id="ou_1", user_id=None),
        name=r"Bad\1Name",
    )

    resolved = FeishuChannel._resolve_mentions("hello @_user_1", [mention])

    assert r"@Bad\1Name (ou_1)" in resolved


def test_feishu_send_with_receipt_honors_override_for_force_send_metadata() -> None:
    channel = FeishuChannel({}, bus=None)
    channel._client = object()
    channel._send_message_sync = lambda *args, **kwargs: "om_123"
    msg = OutboundMessage(
        channel="feishu",
        chat_id="oc_1",
        content="hello",
        metadata={"force_send": True},
    )

    receipt = asyncio.run(channel.send_with_receipt(msg))

    assert receipt.status == "sent"
    assert receipt.provider_message_id == "om_123"


class _FakeResourceResponse:
    def __init__(self, data: bytes, name: str = "a.bin") -> None:
        self.file = io.BytesIO(data)
        self.file_name = name

    def success(self) -> bool:
        return True


def test_feishu_download_file_caps_size(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(feishu_mod, "FEISHU_MAX_INBOUND_MEDIA_BYTES", 10, raising=False)
    response = _FakeResourceResponse(b"x" * 11)
    _install_fake_lark_resource(monkeypatch, response)
    channel = FeishuChannel({}, bus=None)
    channel._client = SimpleNamespace(
        im=SimpleNamespace(
            v1=SimpleNamespace(
                message_resource=SimpleNamespace(get=lambda request: response)
            )
        )
    )

    data, filename = channel._download_file_sync("om_1", "fk", "file")

    assert data is None
    assert filename is None


def test_feishu_download_image_caps_size(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(feishu_mod, "FEISHU_MAX_INBOUND_MEDIA_BYTES", 10, raising=False)
    response = _FakeResourceResponse(b"x" * 11, "a.jpg")
    _install_fake_lark_resource(monkeypatch, response)
    channel = FeishuChannel({}, bus=None)
    channel._client = SimpleNamespace(
        im=SimpleNamespace(
            v1=SimpleNamespace(
                message_resource=SimpleNamespace(get=lambda request: response)
            )
        )
    )

    data, filename = channel._download_image_sync("om_1", "ik")

    assert data is None
    assert filename is None


def test_feishu_at_all_is_not_a_bot_mention() -> None:
    channel = FeishuChannel({}, bus=None)
    channel._bot_open_id = "ou_bot"

    assert channel._is_bot_mentioned(
        SimpleNamespace(content="@_all hello", mentions=[])
    ) is False
    assert channel._is_bot_mentioned(
        SimpleNamespace(
            content="@_all hello",
            mentions=[
                SimpleNamespace(
                    key="@_all",
                    id=SimpleNamespace(open_id="ou_bot", user_id=None),
                )
            ],
        )
    ) is False
    assert channel._is_bot_mentioned(
        SimpleNamespace(
            content="@_user_1 hi",
            mentions=[
                SimpleNamespace(
                    key="@_user_1",
                    id=SimpleNamespace(open_id="ou_bot", user_id=None),
                )
            ],
        )
    ) is True
