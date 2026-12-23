"""Regression tests for S3 channels B review findings (discord/telegram/matrix/email)."""

from __future__ import annotations

import asyncio
import importlib.machinery
import imaplib
import json
import stat
import sys
import types
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from tests.module_os_helpers import patch_module_os


def _install_telegram_stub() -> None:
    def _mod(name: str) -> types.ModuleType:
        mod = types.ModuleType(name)
        mod.__spec__ = importlib.machinery.ModuleSpec(name, None)
        sys.modules[name] = mod
        return mod

    tg = _mod("telegram")

    class _Accepting:
        def __init__(self, *args, **kwargs) -> None:
            for key, value in kwargs.items():
                setattr(self, key, value)

    class _Filter:
        def __or__(self, other): return self
        def __and__(self, other): return self
        def __invert__(self): return self

    class _Filters:
        TEXT = _Filter()
        PHOTO = _Filter()
        VIDEO = _Filter()
        VIDEO_NOTE = _Filter()
        ANIMATION = _Filter()
        VOICE = _Filter()
        AUDIO = _Filter()
        LOCATION = _Filter()
        COMMAND = _Filter()

        class Document:
            ALL = _Filter()

        @staticmethod
        def Regex(*args, **kwargs):
            return _Filter()

    class _ReplyParameters:
        def __init__(self, **kwargs) -> None:
            self.__dict__.update(kwargs)

    class _Builder:
        def __init__(self, app_cls) -> None:
            self._app_cls = app_cls

        def token(self, *args, **kwargs): return self
        def request(self, *args, **kwargs): return self
        def get_updates_request(self, *args, **kwargs): return self
        def build(self): return self._app_cls()

    class _Application:
        def __init__(self, *args, **kwargs) -> None:
            self.bot = _Accepting()
            self.updater = _Accepting()

        @classmethod
        def builder(cls): return _Builder(cls)

        def add_error_handler(self, *args, **kwargs): pass
        def add_handler(self, *args, **kwargs): pass
        async def initialize(self): pass
        async def start(self): pass
        async def stop(self): pass
        async def shutdown(self): pass

    for name in (
        "BotCommand",
        "InlineKeyboardButton",
        "InlineKeyboardMarkup",
        "ReactionTypeEmoji",
        "Update",
    ):
        setattr(tg, name, _Accepting)
    tg.ReplyParameters = _ReplyParameters

    err = _mod("telegram.error")
    for name in ("BadRequest", "NetworkError", "TimedOut"):
        setattr(err, name, type(name, (Exception,), {}))

    class RetryAfter(Exception):
        def __init__(self, retry_after=0) -> None:
            super().__init__(f"retry after {retry_after}")
            self.retry_after = retry_after

    err.RetryAfter = RetryAfter

    ext = _mod("telegram.ext")

    class ContextTypes:
        DEFAULT_TYPE = object

    ext.Application = _Application
    ext.CallbackQueryHandler = _Accepting
    ext.ContextTypes = ContextTypes
    ext.MessageHandler = _Accepting
    ext.filters = _Filters()

    req = _mod("telegram.request")
    req.HTTPXRequest = _Accepting


def _install_discord_stub() -> None:
    if "discord" in sys.modules:
        return
    discord = types.ModuleType("discord")
    discord.__spec__ = importlib.machinery.ModuleSpec("discord", None)

    class AllowedMentions:
        def __init__(self, **kwargs) -> None:
            self.__dict__.update(kwargs)

    class MessageType:
        default = 0
        reply = 1

    class Client:
        def __init__(self, *args, **kwargs) -> None:
            self.allowed_mentions = kwargs.get("allowed_mentions")
            self.user = None

        def is_ready(self): return False
        def is_closed(self): return False
        async def close(self): pass

    class Intents:
        @classmethod
        def none(cls): return cls()

    class File:
        def __init__(self, path) -> None:
            self.path = path

    class _Placeholder:
        pass

    discord.Client = Client
    discord.AllowedMentions = AllowedMentions
    discord.MessageType = MessageType
    discord.Intents = Intents
    discord.File = File
    discord.Message = _Placeholder
    discord.Thread = _Placeholder
    discord.Interaction = _Placeholder
    discord.Attachment = _Placeholder
    discord.PartialMessage = _Placeholder

    app_commands = types.ModuleType("discord.app_commands")
    app_commands.__spec__ = importlib.machinery.ModuleSpec("discord.app_commands", None)

    class CommandTree:
        def __init__(self, client) -> None:
            self.client = client

        def command(self, *args, **kwargs):
            def decorator(fn): return fn
            return decorator

        def error(self, fn): return fn
        async def sync(self): return []

    class AppCommandError(Exception):
        pass

    app_commands.CommandTree = CommandTree
    app_commands.AppCommandError = AppCommandError
    app_commands.describe = lambda *args, **kwargs: (lambda fn: fn)
    discord.app_commands = app_commands

    abc = types.ModuleType("discord.abc")
    abc.__spec__ = importlib.machinery.ModuleSpec("discord.abc", None)

    class Messageable:
        pass

    abc.Messageable = Messageable
    discord.abc = abc

    sys.modules["discord"] = discord
    sys.modules["discord.app_commands"] = app_commands
    sys.modules["discord.abc"] = abc


def _install_nio_stub() -> None:
    if "nio" in sys.modules:
        return
    nio = types.ModuleType("nio")
    nio.__spec__ = importlib.machinery.ModuleSpec("nio", None)

    class _Base:
        pass

    for name in (
        "InviteEvent",
        "JoinError",
        "KeyVerificationCancel",
        "KeyVerificationEvent",
        "KeyVerificationKey",
        "KeyVerificationMac",
        "KeyVerificationStart",
        "MatrixRoom",
        "RoomEncryptedMedia",
        "RoomMessage",
        "RoomMessageMedia",
        "RoomMessageText",
        "RoomSendError",
        "RoomTypingError",
        "SyncError",
        "ToDeviceError",
        "UploadError",
    ):
        setattr(nio, name, type(name, (_Base,), {}))

    class AsyncClientConfig:
        def __init__(self, **kwargs) -> None:
            self.__dict__.update(kwargs)

    class LoginResponse:
        def __init__(self, access_token="tok", device_id="dev") -> None:
            self.access_token = access_token
            self.device_id = device_id

    class RoomSendResponse:
        def __init__(self, event_id="$evt") -> None:
            self.event_id = event_id

    class AsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            self.rooms = {}
            self.key_verifications = {}
            self.homeserver = kwargs.get("homeserver", "")
            self.access_token = None
            self.user_id = kwargs.get("user", "")
            self.device_id = None

        def add_event_callback(self, *args, **kwargs): pass
        def add_to_device_callback(self, *args, **kwargs): pass
        def add_response_callback(self, *args, **kwargs): pass
        def load_store(self): pass
        def stop_sync_forever(self): pass
        async def login(self, password): return LoginResponse()
        async def close(self): pass
        async def room_send(self, **kwargs): return RoomSendResponse()
        async def room_typing(self, **kwargs): return None
        async def content_repository_config(self):
            return SimpleNamespace(upload_size=None)
        async def upload(self, *args, **kwargs): return UploadError()
        async def join(self, room_id): return None
        async def accept_key_verification(self, tx): return None
        async def send_to_device_messages(self): return []
        async def confirm_short_auth_string(self, tx): return None

    nio.AsyncClient = AsyncClient
    nio.AsyncClientConfig = AsyncClientConfig
    nio.LoginResponse = LoginResponse
    nio.RoomSendResponse = RoomSendResponse

    crypto = types.ModuleType("nio.crypto")
    crypto.__spec__ = importlib.machinery.ModuleSpec("nio.crypto", None)
    crypto.__path__ = []
    attachments = types.ModuleType("nio.crypto.attachments")
    attachments.__spec__ = importlib.machinery.ModuleSpec("nio.crypto.attachments", None)
    attachments.decrypt_attachment = lambda *args, **kwargs: b""
    crypto.attachments = attachments
    nio.crypto = crypto

    exceptions = types.ModuleType("nio.exceptions")
    exceptions.__spec__ = importlib.machinery.ModuleSpec("nio.exceptions", None)

    class EncryptionError(Exception):
        pass

    exceptions.EncryptionError = EncryptionError
    nio.exceptions = exceptions

    sys.modules["nio"] = nio
    sys.modules["nio.crypto"] = crypto
    sys.modules["nio.crypto.attachments"] = attachments
    sys.modules["nio.exceptions"] = exceptions


_install_telegram_stub()
_install_discord_stub()
_install_nio_stub()

from src.channels import discord as discord_mod  # noqa: E402
from src.channels import email as email_mod  # noqa: E402
from src.channels import matrix as matrix_mod  # noqa: E402
from src.channels import telegram as telegram_mod  # noqa: E402
from src.channels.bus.events import OutboundMessage  # noqa: E402
from src.channels.email import EmailChannel  # noqa: E402
from src.channels.pairing import store as pairing_store  # noqa: E402

# Keep optional-SDK stubs from changing other test modules' importorskip result.
for _stub_name in (
    "discord",
    "discord.app_commands",
    "discord.abc",
    "nio",
    "nio.crypto",
    "nio.crypto.attachments",
    "nio.exceptions",
):
    sys.modules.pop(_stub_name, None)


@pytest.fixture(autouse=True)
def _ensure_telegram_error_retry_after():
    err = sys.modules.get("telegram.error")
    if err is not None and not hasattr(err, "RetryAfter"):
        err.RetryAfter = type("RetryAfter", (Exception,), {})
    yield


# --------------------------------------------------------------------------- #
# Discord
# --------------------------------------------------------------------------- #


class _DiscordFakeClient:
    def __init__(self, ready: bool = True) -> None:
        self._ready = ready
        self.user = SimpleNamespace(id=999)

    def is_ready(self) -> bool:
        return self._ready

    def is_closed(self) -> bool:
        return False

    async def close(self) -> None:
        pass


class _DiscordTarget:
    def __init__(self, *, fail_first: bool = False) -> None:
        self.sent: list[str | None] = []
        self.edits: list[str | None] = []
        self.fail_first = fail_first
        self.calls = 0

    async def send(self, content: str | None = None, **kwargs):
        self.calls += 1
        if self.fail_first and self.calls == 1:
            raise RuntimeError("send failed")
        self.sent.append(content)
        return self

    async def edit(self, content: str | None = None, **kwargs):
        self.edits.append(content)


def _discord_message(*, guild=None, author_id="111", channel_id=222, content="hi"):
    channel = SimpleNamespace(id=channel_id, parent_id=None, parent=None)
    return SimpleNamespace(
        id=333,
        author=SimpleNamespace(id=author_id),
        channel=channel,
        guild=guild,
        content=content,
        attachments=[],
        mentions=[],
        raw_mentions=[],
        reference=None,
        type=0,
        add_reaction=AsyncMock(),
        remove_reaction=AsyncMock(),
    )


def _make_discord_channel(target: _DiscordTarget | None = None) -> discord_mod.DiscordChannel:
    channel = discord_mod.DiscordChannel(
        discord_mod.DiscordConfig(enabled=True, token="x"), bus=None
    )
    channel._client = _DiscordFakeClient(ready=True)
    if target is not None:
        async def fake_resolve(chat_id: str):
            return target
        channel._resolve_channel = fake_resolve
    channel._stop_typing = AsyncMock()
    channel._clear_reactions = AsyncMock()
    return channel


def test_discord_unapproved_dm_reaches_pairing(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(pairing_store, "_store_path", lambda: tmp_path / "pairing.json")
    channel = _make_discord_channel()
    message = _discord_message(guild=None)
    assert channel._should_accept_inbound(message, "111", "hi") is True

    sent: list[OutboundMessage] = []

    async def fake_send(outbound: OutboundMessage) -> None:
        sent.append(outbound)

    channel.send = fake_send
    asyncio.run(
        channel._handle_message(sender_id="111", chat_id="222", content="hi", is_dm=True)
    )
    assert len(sent) == 1
    assert "pairing code" in sent[0].content.lower()


def test_discord_unapproved_guild_is_rejected() -> None:
    channel = _make_discord_channel()
    message = _discord_message(guild=SimpleNamespace(id=1))
    assert channel._should_accept_inbound(message, "111", "hi") is False


def test_discord_stream_end_without_preview_sends_accumulated_text() -> None:
    target = _DiscordTarget()
    channel = _make_discord_channel(target)
    channel._stream_bufs["123"] = discord_mod._StreamBuf(
        text="Hello, world!", message=None, stream_id="s1"
    )
    asyncio.run(channel.send_delta("123", "", {"_stream_id": "s1", "_stream_end": True}))
    assert target.sent == ["Hello, world!"]
    assert "123" not in channel._stream_bufs


def test_discord_initial_send_failure_then_stream_end_sends_text() -> None:
    target = _DiscordTarget(fail_first=True)
    channel = _make_discord_channel(target)
    meta = {"_stream_id": "s1"}
    with pytest.raises(RuntimeError):
        asyncio.run(channel.send_delta("123", "Hello", meta))
    assert "123" in channel._stream_bufs
    asyncio.run(channel.send_delta("123", "", {**meta, "_stream_end": True}))
    assert target.sent == ["Hello"]
    assert "123" not in channel._stream_bufs


def test_discord_retry_does_not_duplicate_delta() -> None:
    target = _DiscordTarget(fail_first=True)
    channel = _make_discord_channel(target)
    meta = {"_stream_id": "s1"}
    with pytest.raises(RuntimeError):
        asyncio.run(channel.send_delta("123", "Hello", meta))
    asyncio.run(channel.send_delta("123", "Hello", meta))
    assert target.sent == ["Hello"]
    asyncio.run(channel.send_delta("123", "", {**meta, "_stream_end": True}))
    assert target.sent == ["Hello"]


def test_discord_send_raises_when_client_not_ready() -> None:
    channel = _make_discord_channel()
    channel._client = None
    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(OutboundMessage(channel="discord", chat_id="123", content="hi"))
        )


# --------------------------------------------------------------------------- #
# Telegram
# --------------------------------------------------------------------------- #


class _TelegramBot:
    def __init__(self, *, fail_send_times: int = 0, fail_html_once: bool = False) -> None:
        self.send_message_calls: list[dict] = []
        self.edit_message_text_calls: list[dict] = []
        self.delete_message_calls: list[dict] = []
        self.send_chat_action_calls: list[dict] = []
        self._next_id = 100
        self._fail_send_times = fail_send_times
        self._fail_html_once = fail_html_once
        self._html_failed = False

    async def send_message(self, **kwargs):
        self.send_message_calls.append(kwargs)
        if self._fail_send_times > 0:
            self._fail_send_times -= 1
            raise RuntimeError("send failed")
        if (
            self._fail_html_once
            and kwargs.get("parse_mode") == "HTML"
            and not self._html_failed
        ):
            self._html_failed = True
            raise telegram_mod.BadRequest("html parse failed")
        self._next_id += 1
        return SimpleNamespace(message_id=self._next_id)

    async def edit_message_text(self, **kwargs):
        self.edit_message_text_calls.append(kwargs)
        return SimpleNamespace(message_id=kwargs.get("message_id"))

    async def delete_message(self, **kwargs):
        self.delete_message_calls.append(kwargs)

    async def send_chat_action(self, **kwargs):
        self.send_chat_action_calls.append(kwargs)

    async def do_api_request(self, *args, **kwargs):
        raise RuntimeError("rich send failed")


def _make_telegram_channel(bot: _TelegramBot, **config) -> telegram_mod.TelegramChannel:
    cfg = {"token": "x", "streaming": True, **config}
    channel = telegram_mod.TelegramChannel(cfg, bus=None)
    channel._app = SimpleNamespace(bot=bot)
    return channel


def test_telegram_retry_does_not_duplicate_delta() -> None:
    bot = _TelegramBot(fail_send_times=1)
    channel = _make_telegram_channel(bot)
    meta = {"_stream_id": "s1"}
    with pytest.raises(RuntimeError):
        asyncio.run(channel.send_delta("42", "Hello", meta))
    asyncio.run(channel.send_delta("42", "Hello", meta))
    assert bot.send_message_calls[1]["text"] == "Hello"
    asyncio.run(channel.send_delta("42", "", {**meta, "_stream_end": True}))
    assert bot.edit_message_text_calls[-1]["text"] == "Hello"


def test_telegram_edit_retry_does_not_duplicate_delta() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot)
    meta = {"_stream_id": "s1"}
    asyncio.run(channel.send_delta("42", "Hello", meta))
    original_edit = bot.edit_message_text
    calls = {"n": 0}

    async def flaky_edit(**kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("edit failed")
        return await original_edit(**kwargs)

    bot.edit_message_text = flaky_edit
    channel._stream_bufs["42"].last_edit = 0
    with pytest.raises(RuntimeError):
        asyncio.run(channel.send_delta("42", " world", meta))
    channel._stream_bufs["42"].last_edit = 0
    asyncio.run(channel.send_delta("42", " world", meta))
    assert channel._stream_bufs["42"].text == "Hello world"


def test_telegram_stream_buffers_keyed_by_chat_and_thread() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot)
    asyncio.run(
        channel.send_delta("42", "topic one", {"_stream_id": "s1", "message_thread_id": 1})
    )
    asyncio.run(
        channel.send_delta("42", "topic two", {"_stream_id": "s2", "message_thread_id": 2})
    )
    assert set(channel._stream_bufs) == {"42:1", "42:2"}
    assert channel._stream_bufs["42:1"].text == "topic one"
    assert channel._stream_bufs["42:2"].text == "topic two"
    asyncio.run(
        channel.send_delta(
            "42", "", {"_stream_id": "s1", "message_thread_id": 1, "_stream_end": True}
        )
    )
    assert "42:1" not in channel._stream_bufs
    assert "42:2" in channel._stream_bufs
    assert bot.edit_message_text_calls[-1]["text"] == "topic one"


def test_telegram_overflow_fallback_uses_raw_text_and_thread() -> None:
    bot = _TelegramBot(fail_html_once=True)
    channel = _make_telegram_channel(bot)
    raw = "**bold** " * 500
    channel._stream_bufs["42:7"] = telegram_mod._StreamBuf(
        text=raw, message_id=100, stream_id="s1"
    )
    asyncio.run(
        channel.send_delta(
            "42",
            "",
            {"_stream_id": "s1", "_stream_end": True, "message_thread_id": 7},
        )
    )
    assert bot.send_message_calls
    for call in bot.send_message_calls:
        assert call.get("message_thread_id") == 7
        assert "&lt;b&gt;" not in call["text"]
    assert any("<b>bold</b>" in call["text"] for call in bot.send_message_calls)


class _CallbackQuery:
    def __init__(
        self,
        *,
        data: str = "btn",
        chat_id: int = 42,
        thread_id: int | None = None,
        is_forum: bool = False,
        chat_type: str = "supergroup",
        message_id: int = 99,
    ) -> None:
        self.id = "cb1"
        self.data = data
        self.answer_calls: list[tuple] = []
        self.message = SimpleNamespace(
            chat_id=chat_id,
            message_id=message_id,
            message_thread_id=thread_id,
            chat=SimpleNamespace(id=chat_id, type=chat_type, is_forum=is_forum),
            edit_reply_markup=AsyncMock(),
        )

    async def answer(self, *args, **kwargs) -> None:
        self.answer_calls.append((args, kwargs))


def _callback_update(query: _CallbackQuery, user_id: int = 111):
    return SimpleNamespace(
        callback_query=query,
        effective_user=SimpleNamespace(id=user_id, username="u", first_name="U"),
    )


def test_telegram_unauthorized_callback_is_answered() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot, allow_from=["999"])
    query = _CallbackQuery()
    asyncio.run(channel._on_callback_query(_callback_update(query), None))
    assert query.answer_calls


def test_telegram_callback_carries_thread_context() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot, allow_from=["*"])
    query = _CallbackQuery(thread_id=7, is_forum=True)
    captured: dict = {}

    async def fake_handle(**kwargs) -> None:
        captured.update(kwargs)

    channel._handle_message = fake_handle
    channel._start_typing = lambda chat_id: None
    asyncio.run(channel._on_callback_query(_callback_update(query), None))
    assert captured["metadata"]["message_thread_id"] == 7
    assert captured["metadata"]["is_forum"] is True
    assert captured["session_key"] == "telegram:42:topic:7"
    assert query.answer_calls


def test_telegram_callback_cancels_typing_on_error() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot, allow_from=["*"])
    query = _CallbackQuery()

    async def boom(**kwargs) -> None:
        raise RuntimeError("bus down")

    channel._handle_message = boom

    async def scenario() -> None:
        with pytest.raises(RuntimeError):
            await channel._on_callback_query(_callback_update(query), None)
        assert "42" not in channel._typing_tasks

    asyncio.run(scenario())


def _telegram_message(
    *,
    chat_id: int = 42,
    message_id: int = 1,
    text: str = "hi",
    media_group_id: str | None = "g1",
    thread_id: int | None = None,
):
    chat = SimpleNamespace(id=chat_id, type="private", is_forum=False)
    return SimpleNamespace(
        chat_id=chat_id,
        chat=chat,
        message_id=message_id,
        message_thread_id=thread_id,
        text=text,
        caption=None,
        location=None,
        media_group_id=media_group_id,
        reply_to_message=None,
        photo=None,
        voice=None,
        audio=None,
        document=None,
        video=None,
        video_note=None,
        animation=None,
    )


def test_telegram_media_group_race_does_not_strand_buffer() -> None:
    bot = _TelegramBot()
    channel = _make_telegram_channel(bot, allow_from=["*"])
    channel._MEDIA_GROUP_FLUSH_DELAY = 0.01
    channel._start_typing = lambda chat_id: None

    async def noop_reaction(*args, **kwargs) -> None:
        pass

    channel._add_reaction = noop_reaction
    handled: list[str] = []
    entered = asyncio.Event()
    release = asyncio.Event()

    async def fake_handle(**kwargs) -> None:
        handled.append(kwargs["content"])
        if len(handled) == 1:
            entered.set()
            await release.wait()

    channel._handle_message = fake_handle

    async def scenario() -> None:
        user = SimpleNamespace(id=111, username="u", first_name="U")
        update1 = SimpleNamespace(
            message=_telegram_message(message_id=1, text="first", media_group_id="g1"),
            effective_user=user,
        )
        update2 = SimpleNamespace(
            message=_telegram_message(message_id=2, text="second", media_group_id="g1"),
            effective_user=user,
        )
        await channel._process_message_update(update1, None)
        await asyncio.wait_for(entered.wait(), timeout=1.0)
        await channel._process_message_update(update2, None)
        release.set()
        for _ in range(100):
            if not channel._media_group_buffers and not channel._media_group_tasks:
                break
            await asyncio.sleep(0.01)
        assert not channel._media_group_buffers
        assert not channel._media_group_tasks
        assert handled == ["first", "second"]

    asyncio.run(scenario())


def test_telegram_send_raises_when_not_running() -> None:
    channel = telegram_mod.TelegramChannel({"token": "x"}, bus=None)
    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(OutboundMessage(channel="telegram", chat_id="42", content="hi"))
        )


def test_telegram_failed_start_resets_running(monkeypatch) -> None:
    channel = telegram_mod.TelegramChannel({"token": "x"}, bus=None)

    class FailingApp:
        def __init__(self) -> None:
            self.bot = SimpleNamespace()
            self.updater = SimpleNamespace(stop=AsyncMock())

        async def initialize(self):
            raise RuntimeError("init failed")

        async def start(self): pass
        async def stop(self): pass
        async def shutdown(self): pass
        def add_error_handler(self, *args): pass
        def add_handler(self, *args): pass

    class Builder:
        def token(self, *args): return self
        def request(self, *args): return self
        def get_updates_request(self, *args): return self
        def build(self): return FailingApp()

    class FailingApplication:
        @classmethod
        def builder(cls): return Builder()

    monkeypatch.setattr(telegram_mod, "Application", FailingApplication)
    with pytest.raises(RuntimeError):
        asyncio.run(channel.start())
    assert channel._running is False


# --------------------------------------------------------------------------- #
# Matrix
# --------------------------------------------------------------------------- #


def _make_matrix_channel(**config) -> matrix_mod.MatrixChannel:
    return matrix_mod.MatrixChannel(config, bus=None)


def test_matrix_stream_end_keeps_buffer_until_send_succeeds() -> None:
    channel = _make_matrix_channel()
    chat_id = "!room:example.org"
    channel._stream_bufs[chat_id] = matrix_mod._StreamBuf(text="Hello", event_id=None)
    calls: list[tuple[str, dict]] = []

    async def fake_send(room_id: str, content: dict):
        calls.append((room_id, content))
        if len(calls) == 1:
            raise RuntimeError("transient")
        return SimpleNamespace(event_id="$evt")

    channel._send_room_content = fake_send
    channel._stop_typing_keepalive = AsyncMock()
    with pytest.raises(RuntimeError):
        asyncio.run(channel.send_delta(chat_id, "", {"_stream_end": True}))
    assert chat_id in channel._stream_bufs
    asyncio.run(channel.send_delta(chat_id, "", {"_stream_end": True}))
    assert len(calls) == 2
    assert chat_id not in channel._stream_bufs


def test_matrix_unapproved_dm_reaches_pairing() -> None:
    channel = _make_matrix_channel(allow_from=[])
    room = SimpleNamespace(room_id="!dm:example.org", member_count=2, display_name="DM")
    event = SimpleNamespace(
        sender="@alice:example.org", body="hi", event_id="$evt", server_timestamp=None
    )
    assert channel._should_process_message(room, event) is True

    captured: dict = {}

    async def fake_handle(**kwargs) -> None:
        captured.update(kwargs)

    channel._handle_message = fake_handle
    channel._start_typing_keepalive = AsyncMock()
    asyncio.run(channel._on_message(room, event))
    assert captured["is_dm"] is True


def test_matrix_unapproved_group_is_rejected() -> None:
    channel = _make_matrix_channel(allow_from=[])
    room = SimpleNamespace(room_id="!group:example.org", member_count=5, display_name="Group")
    event = SimpleNamespace(
        sender="@alice:example.org", body="hi", event_id="$evt", server_timestamp=None
    )
    assert channel._should_process_message(room, event) is False


def test_matrix_unapproved_dm_media_skips_download_and_reaches_pairing() -> None:
    channel = _make_matrix_channel(allow_from=[])
    room = SimpleNamespace(room_id="!dm:example.org", member_count=2, display_name="DM")
    event = SimpleNamespace(
        sender="@alice:example.org", body="", event_id="$evt", server_timestamp=None
    )
    fetched: list[bool] = []

    async def fake_fetch(room, event):
        fetched.append(True)
        return None, ""

    captured: dict = {}

    async def fake_handle(**kwargs) -> None:
        captured.update(kwargs)

    channel._fetch_media_attachment = fake_fetch
    channel._handle_message = fake_handle
    asyncio.run(channel._on_media_message(room, event))

    assert fetched == []
    assert captured["content"] == ""
    assert captured["is_dm"] is True


def test_matrix_session_file_is_atomic_and_private(tmp_path) -> None:
    channel = _make_matrix_channel()
    channel.session_path = tmp_path / "session.json"
    resp = SimpleNamespace(access_token="secret-token", device_id="DEV")
    channel._write_session_to_disk(resp)
    assert channel.session_path.exists()
    assert stat.S_IMODE(channel.session_path.stat().st_mode) == 0o600
    data = json.loads(channel.session_path.read_text(encoding="utf-8"))
    assert data == {"access_token": "secret-token", "device_id": "DEV"}
    assert list(tmp_path.iterdir()) == [channel.session_path]


def test_matrix_session_file_saves_when_fchmod_is_unavailable(tmp_path, monkeypatch) -> None:
    channel = _make_matrix_channel()
    channel.session_path = tmp_path / "session.json"
    patch_module_os(monkeypatch, matrix_mod, fchmod=None)
    resp = SimpleNamespace(access_token="secret-token", device_id="DEV")
    channel._write_session_to_disk(resp)
    assert channel.session_path.exists()
    data = json.loads(channel.session_path.read_text(encoding="utf-8"))
    assert data == {"access_token": "secret-token", "device_id": "DEV"}
    assert list(tmp_path.iterdir()) == [channel.session_path]


def test_matrix_sas_requires_confirmation_by_default() -> None:
    channel = _make_matrix_channel(sasVerification=True, allow_from=["*"])
    calls: list[tuple] = []

    class FakeClient:
        key_verifications: dict = {}

        async def accept_key_verification(self, tx):
            calls.append(("accept", tx))
            return None

        async def send_to_device_messages(self):
            calls.append(("send",))
            return []

        async def confirm_short_auth_string(self, tx):
            calls.append(("confirm", tx))
            return None

    channel.client = FakeClient()
    event = object.__new__(matrix_mod.KeyVerificationStart)
    event.sender = "@alice:example.org"
    event.transaction_id = "tx1"
    event.short_authentication_string = ["emoji"]
    asyncio.run(channel._handle_key_verification_event(event))
    assert calls == []


def test_matrix_sas_auto_confirm_is_explicit_opt_in() -> None:
    channel = _make_matrix_channel(
        sasVerification=True, sasAutoConfirm=True, allow_from=["*"]
    )
    assert channel.config.sas_auto_confirm is True
    calls: list[tuple] = []

    class FakeClient:
        key_verifications: dict = {}

        async def accept_key_verification(self, tx):
            calls.append(("accept", tx))
            return None

        async def send_to_device_messages(self):
            calls.append(("send",))
            return []

        async def confirm_short_auth_string(self, tx):
            calls.append(("confirm", tx))
            return None

    channel.client = FakeClient()
    start = object.__new__(matrix_mod.KeyVerificationStart)
    start.sender = "@alice:example.org"
    start.transaction_id = "tx1"
    start.short_authentication_string = ["emoji"]
    asyncio.run(channel._handle_key_verification_event(start))
    key = object.__new__(matrix_mod.KeyVerificationKey)
    key.sender = "@alice:example.org"
    key.transaction_id = "tx1"
    asyncio.run(channel._handle_key_verification_event(key))
    assert ("accept", "tx1") in calls
    assert ("confirm", "tx1") in calls


def test_matrix_sas_verification_does_not_trust_unverified_devices() -> None:
    channel = _make_matrix_channel(sasVerification=True)
    captured: dict = {}

    class FakeClient:
        async def room_send(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(event_id="$evt")

    channel.client = FakeClient()
    asyncio.run(
        channel._send_room_content(
            "!room:example.org", {"msgtype": "m.text", "body": "hi"}
        )
    )
    assert captured["ignore_unverified_devices"] is False


def test_matrix_default_config_still_sends_to_unverified_devices() -> None:
    channel = _make_matrix_channel()
    captured: dict = {}

    class FakeClient:
        async def room_send(self, **kwargs):
            captured.update(kwargs)
            return SimpleNamespace(event_id="$evt")

    channel.client = FakeClient()
    asyncio.run(
        channel._send_room_content(
            "!room:example.org", {"msgtype": "m.text", "body": "hi"}
        )
    )
    assert captured["ignore_unverified_devices"] is True


def test_matrix_edit_payload_includes_formatted_content() -> None:
    content = matrix_mod._build_matrix_text_content("**bold**", event_id="$evt")
    assert content["format"] == matrix_mod.MATRIX_HTML_FORMAT
    assert content["formatted_body"] == "<p><strong>bold</strong></p>"
    assert content["m.new_content"]["format"] == matrix_mod.MATRIX_HTML_FORMAT
    assert content["m.new_content"]["formatted_body"] == "<p><strong>bold</strong></p>"


def test_matrix_attachment_without_declared_size_is_not_rejected(tmp_path) -> None:
    channel = _make_matrix_channel()
    channel._media_dir = lambda: tmp_path

    async def fake_limit() -> int:
        return 100

    async def fake_download(url: str, limit: int) -> bytes:
        return b"hello"

    channel._effective_media_limit_bytes = fake_limit
    channel._download_media_bytes = fake_download
    event = SimpleNamespace(
        url="mxc://example.org/abc",
        body="file.txt",
        event_id="$evt",
        source={"content": {"msgtype": "m.file", "body": "file.txt"}},
    )
    room = SimpleNamespace(room_id="!room:example.org")
    attachment, marker = asyncio.run(channel._fetch_media_attachment(room, event))
    assert attachment is not None
    assert attachment["size_bytes"] == 5
    assert marker.startswith("[attachment: ")


def test_matrix_media_download_sets_timeout(monkeypatch) -> None:
    channel = _make_matrix_channel()
    channel.client = SimpleNamespace(
        homeserver="https://matrix.example.org", access_token="tok"
    )
    captured: dict = {}

    class FakeContent:
        async def iter_chunked(self, size):
            yield b"data"

    class FakeResponse:
        status = 200
        headers = {}
        content = FakeContent()

        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False

    class FakeSession:
        def __init__(self, timeout=None, headers=None) -> None:
            captured["timeout"] = timeout
            captured["headers"] = headers

        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False

        def get(self, url, params=None):
            return FakeResponse()

    monkeypatch.setattr(matrix_mod.aiohttp, "ClientSession", FakeSession)
    data = asyncio.run(channel._download_media_bytes("mxc://example.org/abc", 100))
    assert data == b"data"
    timeout = captured["timeout"]
    assert timeout.total is not None
    assert timeout.total > 0


def test_matrix_send_raises_when_not_connected() -> None:
    channel = _make_matrix_channel()
    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(
                OutboundMessage(channel="matrix", chat_id="!room:example.org", content="hi")
            )
        )


def test_matrix_failed_start_resets_running(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(matrix_mod, "get_runtime_subdir", lambda name: tmp_path / name)
    monkeypatch.setattr(matrix_mod, "get_data_dir", lambda: tmp_path / "data")
    channel = _make_matrix_channel(
        user_id="@bot:example.org", homeserver="https://matrix.example.org"
    )
    asyncio.run(channel.start())
    assert channel._running is False


def test_matrix_login_failure_resets_running(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(matrix_mod, "get_runtime_subdir", lambda name: tmp_path / name)
    monkeypatch.setattr(matrix_mod, "get_data_dir", lambda: tmp_path / "data")
    channel = _make_matrix_channel(
        user_id="@bot:example.org", password="pw", homeserver="https://matrix.example.org"
    )

    class FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            self.rooms = {}
            self.key_verifications = {}

        def add_event_callback(self, *args, **kwargs): pass
        def add_to_device_callback(self, *args, **kwargs): pass
        def add_response_callback(self, *args, **kwargs): pass

        async def login(self, password):
            return object()

    monkeypatch.setattr(matrix_mod, "AsyncClient", FakeClient)
    asyncio.run(channel.start())
    assert channel._running is False


# --------------------------------------------------------------------------- #
# Email
# --------------------------------------------------------------------------- #


class _FakeImapClient:
    def __init__(self, *, messages=None, capabilities: bytes = b"") -> None:
        self.messages = messages or []
        self.store_calls: list[tuple] = []
        self.select_calls: list[str] = []
        self.uid_calls: list[tuple] = []
        self.logged_out = False
        self._capabilities = capabilities

    def login(self, user, password): return ("OK", [b""])
    def xatom(self, *args, **kwargs): return ("OK", [b""])

    def select(self, mailbox):
        self.select_calls.append(mailbox)
        return ("OK", [b""])

    def search(self, charset, *criteria):
        ids = [str(i).encode() for i, _, _ in self.messages]
        return ("OK", [b" ".join(ids)])

    def fetch(self, imap_id, spec):
        for i, raw, uid in self.messages:
            if str(i).encode() == imap_id:
                return ("OK", [(f"{i} (UID {uid} BODY[] {{...}}".encode(), raw)])
        return ("OK", [])

    def store(self, imap_id, flags, value):
        self.store_calls.append((imap_id, flags, value))
        return ("OK", [b""])

    def uid(self, command, *args):
        self.uid_calls.append((command, *args))
        return ("OK", [b""])

    def capability(self):
        return ("OK", [self._capabilities])

    def logout(self):
        self.logged_out = True


def _email_config(**overrides) -> dict:
    base = {
        "enabled": True,
        "consent_granted": True,
        "imap_host": "imap.example.test",
        "imap_username": "bot@example.test",
        "imap_password": "pw",
        "smtp_host": "smtp.example.test",
        "smtp_username": "bot@example.test",
        "smtp_password": "pw",
        "from_address": "bot@example.test",
        "allow_from": ["*"],
        "verify_spf": False,
        "verify_dkim": False,
    }
    base.update(overrides)
    return base


def _raw_email(sender: str = "sender@example.test", subject: str = "hello") -> bytes:
    return (
        f"From: {sender}\r\n"
        f"To: bot@example.test\r\n"
        f"Subject: {subject}\r\n"
        f"Message-ID: <m1@example.test>\r\n"
        f"Content-Type: text/plain\r\n\r\n"
        f"body\r\n"
    ).encode()


def test_email_unauthorized_mail_is_returned_for_pairing(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(pairing_store, "_store_path", lambda: tmp_path / "pairing.json")
    channel = EmailChannel(
        _email_config(allow_from=["allowed@example.test"]), bus=None
    )
    client = _FakeImapClient(messages=[(1, _raw_email("stranger@example.test"), 10)])
    monkeypatch.setattr(channel, "_open_imap_client", lambda **kwargs: client)
    messages, _skipped = channel._fetch_new_messages()
    assert len(messages) == 1
    assert messages[0]["sender"] == "stranger@example.test"
    assert messages[0]["metadata"]["unauthorized"] is True
    assert client.store_calls == [(b"1", "+FLAGS", "\\Seen")]


def test_email_start_sends_pairing_code_to_unauthorized_sender(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(pairing_store, "_store_path", lambda: tmp_path / "pairing.json")
    channel = EmailChannel(
        _email_config(allow_from=["allowed@example.test"]), bus=None
    )
    sent = []
    monkeypatch.setattr(channel, "_smtp_send", lambda msg: sent.append(msg))

    def fake_fetch():
        channel._running = False
        return (
            [
                {
                    "sender": "stranger@example.test",
                    "subject": "hello",
                    "message_id": "<m1@example.test>",
                    "content": "",
                    "metadata": {"uid": "10", "unauthorized": True},
                    "media": [],
                }
            ],
            set(),
        )

    monkeypatch.setattr(channel, "_fetch_new_messages", fake_fetch)
    asyncio.run(channel.start())
    assert len(sent) == 1
    assert sent[0]["To"] == "stranger@example.test"
    assert "pairing code" in sent[0].get_body().get_content().lower()


def test_email_imap_client_sets_socket_timeout(monkeypatch) -> None:
    captured: dict = {}

    class FakeIMAP:
        def __init__(self, host, port, **kwargs) -> None:
            captured.update(kwargs)
            captured["host"] = host

        def login(self, *args): return ("OK", [b""])
        def select(self, mailbox): return ("OK", [b""])
        def logout(self): pass

    monkeypatch.setattr(imaplib, "IMAP4_SSL", FakeIMAP)
    channel = EmailChannel(_email_config(), bus=None)
    client = channel._open_imap_client("INBOX")
    assert client is not None
    assert captured.get("timeout") is not None
    assert captured["timeout"] > 0


def test_email_imap_plain_client_sets_socket_timeout(monkeypatch) -> None:
    captured: dict = {}

    class FakeIMAP:
        def __init__(self, host, port, **kwargs) -> None:
            captured.update(kwargs)

        def login(self, *args): return ("OK", [b""])
        def select(self, mailbox): return ("OK", [b""])
        def logout(self): pass

    monkeypatch.setattr(imaplib, "IMAP4", FakeIMAP)
    channel = EmailChannel(
        _email_config(imap_use_ssl=False, imap_use_tls=False), bus=None
    )
    client = channel._open_imap_client("INBOX")
    assert client is not None
    assert captured.get("timeout") is not None


def test_email_reply_detection_and_threading_are_case_insensitive(monkeypatch) -> None:
    channel = EmailChannel(_email_config(), bus=None)
    channel._last_subject_by_chat["alice@example.test"] = "Hello"
    channel._last_message_id_by_chat["alice@example.test"] = "<m1@example.test>"
    sent = []
    monkeypatch.setattr(channel, "_smtp_send", lambda msg: sent.append(msg))
    asyncio.run(
        channel.send(
            OutboundMessage(
                channel="email", chat_id="Alice@Example.Test", content="reply"
            )
        )
    )
    assert len(sent) == 1
    assert sent[0]["Subject"] == "Re: Hello"
    assert sent[0]["In-Reply-To"] == "<m1@example.test>"
    assert sent[0]["References"] == "<m1@example.test>"


@pytest.mark.parametrize("verify_spf,verify_dkim", [(True, False), (False, True)])
def test_email_rejected_authentication_marks_message_seen(
    monkeypatch, verify_spf: bool, verify_dkim: bool
) -> None:
    channel = EmailChannel(
        _email_config(
            verify_spf=verify_spf,
            verify_dkim=verify_dkim,
            trusted_authserv_id="",
        ),
        bus=None,
    )
    client = _FakeImapClient(messages=[(1, _raw_email(), 10)])
    monkeypatch.setattr(channel, "_open_imap_client", lambda **kwargs: client)
    messages, _skipped = channel._fetch_messages(
        ("UNSEEN",), mark_seen=True, dedupe=True, limit=0
    )
    assert messages == []
    assert client.store_calls == [(b"1", "+FLAGS", "\\Seen")]


def test_email_select_quotes_mailbox(monkeypatch) -> None:
    selected: list[str] = []

    class FakeIMAP:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def login(self, *args): return ("OK", [b""])

        def select(self, mailbox):
            selected.append(mailbox)
            return ("OK", [b""])

        def logout(self): pass

    monkeypatch.setattr(imaplib, "IMAP4_SSL", FakeIMAP)
    channel = EmailChannel(_email_config(), bus=None)
    channel._open_imap_client("My Folder")
    assert selected == ['"My Folder"']


def test_email_move_quotes_target_mailbox() -> None:
    channel = EmailChannel(
        _email_config(
            post_action="move", post_action_move_mailbox="Archive 2026"
        ),
        bus=None,
    )
    client = _FakeImapClient(capabilities=b"MOVE")
    channel._apply_post_action(
        client, "10", email_mod._ServerFeatures(move=True, uidplus=False)
    )
    assert client.uid_calls == [("MOVE", "10", '"Archive 2026"')]


def test_email_copy_fallback_quotes_target_mailbox() -> None:
    channel = EmailChannel(
        _email_config(
            post_action="move", post_action_move_mailbox="Archive 2026"
        ),
        bus=None,
    )
    client = _FakeImapClient(capabilities=b"")
    channel._apply_post_action(
        client, "10", email_mod._ServerFeatures(move=False, uidplus=False)
    )
    assert client.uid_calls[0] == ("COPY", "10", '"Archive 2026"')


def test_email_html_to_text_unescapes_before_stripping_tags() -> None:
    result = EmailChannel._html_to_text(
        "&lt;script&gt;alert(1)&lt;/script&gt;<p>Hello &amp; bye</p>"
    )
    assert "<script>" not in result
    assert "</script>" not in result
    assert "Hello & bye" in result


def test_email_send_raises_on_missing_recipient() -> None:
    channel = EmailChannel(_email_config(), bus=None)
    with pytest.raises((ValueError, RuntimeError)):
        asyncio.run(
            channel.send(OutboundMessage(channel="email", chat_id="   ", content="hi"))
        )


def test_email_send_raises_when_not_configured() -> None:
    channel = EmailChannel(_email_config(consent_granted=False), bus=None)
    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(
                OutboundMessage(channel="email", chat_id="a@b.test", content="hi")
            )
        )


def test_email_send_raises_without_smtp_host() -> None:
    channel = EmailChannel(_email_config(smtp_host=""), bus=None)
    with pytest.raises(RuntimeError):
        asyncio.run(
            channel.send(
                OutboundMessage(channel="email", chat_id="a@b.test", content="hi")
            )
        )
