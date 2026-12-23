"""Regression tests for KOVA-12 low-severity backend findings (set A)."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from tests.slack_stubs import install_slack_stubs

install_slack_stubs()

from slack_sdk.socket_mode.request import SocketModeRequest  # noqa: E402

import api_server  # noqa: E402
from src.api import security  # noqa: E402
from src.channels.bus.queue import MessageBus  # noqa: E402
from src.channels.slack import SlackChannel, SlackConfig  # noqa: E402
from src.channels.websocket import WebSocketChannel  # noqa: E402
from src.channelsui.gateway_services import build_gateway_services  # noqa: E402
from src.config.accessor import reset_env_config  # noqa: E402
from src.config import dotenv as dotenv_mod  # noqa: E402
from src.config.dotenv import _read_env_values, _write_env_values  # noqa: E402
from src.governance import ledger as ledger_mod  # noqa: E402
from src.governance.ledger import (  # noqa: E402
    LedgerCorruptionError,
    append_record,
    rotate_if_needed,
)


@pytest.fixture(autouse=True)
def _clean_auth_env(monkeypatch: pytest.MonkeyPatch):
    for name in (
        "API_AUTH_KEY",
        "VIBE_TRADING_API_KEY",
        "API_ALLOWED_HOSTS",
        "CORS_ORIGINS",
        "VIBE_TRADING_EXTRA_CORS_ORIGINS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(api_server, "_API_KEY", "")
    reset_env_config()
    with security._sse_tickets_lock:
        security._sse_tickets.clear()
    yield
    with security._sse_tickets_lock:
        security._sse_tickets.clear()
    reset_env_config()


def _loopback_client() -> TestClient:
    return TestClient(
        api_server.app, client=("127.0.0.1", 50000), raise_server_exceptions=False
    )


# ---------------------------------------------------------------------------
# P7 — untrusted loopback Host accepts SSE ticket; ?api_key= is rejected
# ---------------------------------------------------------------------------


def test_loopback_public_host_accepts_minted_sse_ticket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = _loopback_client()

    minted = client.post(
        "/auth/sse-ticket",
        headers={"Host": "kova.example.com", "Authorization": "Bearer secret"},
    )
    assert minted.status_code == 200
    ticket = minted.json()["ticket"]

    first = client.get(
        f"/sessions/missing/events?ticket={ticket}",
        headers={"Host": "kova.example.com"},
    )
    assert first.status_code in {404, 501}

    # Middleware peeks without consuming, but the route consumed the ticket:
    # replaying it must be rejected by the host guard.
    replay = client.get(
        f"/sessions/missing/events?ticket={ticket}",
        headers={"Host": "kova.example.com"},
    )
    assert replay.status_code == 403
    assert replay.json()["detail"] == "Untrusted local API host"


def test_loopback_public_host_rejects_bad_sse_ticket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()
    client = _loopback_client()

    response = client.get(
        "/sessions/missing/events?ticket=not-a-real-ticket",
        headers={"Host": "kova.example.com"},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Untrusted local API host"


def test_loopback_public_host_rejects_api_key_query_in_middleware(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("API_AUTH_KEY", "secret")
    monkeypatch.setattr(api_server, "_API_KEY", "secret")
    reset_env_config()

    async def call_next(request):
        return SimpleNamespace(status_code=200)

    from starlette.requests import Request

    def request_with(query: bytes, authorization: bytes | None = None) -> Request:
        headers = [(b"host", b"kova.example.com")]
        if authorization is not None:
            headers.append((b"authorization", authorization))
        return Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/runs",
                "raw_path": b"/runs",
                "query_string": query,
                "headers": headers,
                "client": ("127.0.0.1", 50000),
                "scheme": "http",
                "server": ("testserver", 80),
            }
        )

    for query in (b"api_key=secret", b"api_key=wrong"):
        denied = asyncio.run(
            security._reject_untrusted_loopback_host(request_with(query), call_next)
        )
        assert denied.status_code == 403
        assert json.loads(denied.body)["detail"] == "Untrusted local API host"

    ok = asyncio.run(
        security._reject_untrusted_loopback_host(
            request_with(b"", b"Bearer secret"), call_next
        )
    )
    assert ok.status_code == 200


# ---------------------------------------------------------------------------
# P8 — Slack DM allowlist precedence and handler authorization
# ---------------------------------------------------------------------------


def test_slack_dm_allowlist_uses_dm_allow_from_when_set() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["U_OWNER"],
    )
    config.dm.policy = "allowlist"
    config.dm.allow_from = ["U_A", "U_B"]
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_A", "D1", "im") is True
    assert channel._is_allowed("U_B", "D1", "im") is True
    assert channel._is_allowed("U_OWNER", "D1", "im") is False
    assert channel._is_allowed("U_RANDOM", "D1", "im") is False
    assert channel._is_allowed("U_A", "C1", "channel") is False
    assert channel._is_allowed("U_OWNER", "C1", "channel") is True


def test_slack_dm_allowlist_top_level_wildcard_does_not_open_locked_dms() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["*"],
    )
    config.dm.policy = "allowlist"
    config.dm.allow_from = ["U_A"]
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_A", "D1", "im") is True
    assert channel._is_allowed("U_RANDOM", "D1", "im") is False
    assert channel._is_allowed("U_RANDOM", "C1", "channel") is True


def test_slack_dm_allowlist_wildcard_allows_any_sender() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["*"],
    )
    config.dm.policy = "allowlist"
    config.dm.allow_from = []
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_ANYONE", "D1", "im") is True


def test_slack_dm_allowlist_empty_union_denies() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
    )
    config.dm.policy = "allowlist"
    channel = SlackChannel(config, MessageBus())

    assert channel._is_allowed("U_RANDOM", "D1", "im") is False


def test_slack_dm_allowlisted_sender_reaches_bus_through_handler() -> None:
    config = SlackConfig(
        enabled=True,
        bot_token="xoxb-test",
        app_token="xapp-test",
        allow_from=["U_OWNER"],
    )
    config.dm.policy = "allowlist"
    config.dm.allow_from = ["U_A", "U_B"]
    bus = MessageBus()
    channel = SlackChannel(config, bus)
    channel._web_client = None
    channel._bot_user_id = None
    channel.config.reply_in_thread = False
    client = AsyncMock()
    req = SocketModeRequest(
        type="events_api",
        envelope_id="env-dm",
        payload={
            "event": {
                "type": "message",
                "user": "U_A",
                "channel": "D123",
                "channel_type": "im",
                "text": "hello",
                "ts": "1.1",
            }
        },
    )

    asyncio.run(channel._on_socket_request(client, req))

    message = bus.inbound.get_nowait()
    assert (message.sender_id, message.chat_id, message.content) == (
        "U_A",
        "D123",
        "hello",
    )
    assert bus.inbound.empty()


# ---------------------------------------------------------------------------
# Low — Weixin CDN redirect falls back to encrypt_query_param
# ---------------------------------------------------------------------------


class _MediaResponse:
    def __init__(
        self,
        content: bytes = b"",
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


class _SequenceMediaClient:
    def __init__(self, responses: list[_MediaResponse]) -> None:
        self._responses = list(responses)
        self.calls: list[tuple[str, dict]] = []

    async def get(self, url: str, **kwargs) -> _MediaResponse:
        self.calls.append((url, kwargs))
        return self._responses.pop(0)


def test_weixin_full_url_redirect_falls_back_to_encrypt_query_param(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import src.channels.weixin as weixin_mod
    from src.channels.weixin import WeixinChannel

    monkeypatch.setattr(weixin_mod, "get_media_dir", lambda name: tmp_path)
    channel = WeixinChannel({}, bus=None)
    client = _SequenceMediaClient(
        [
            _MediaResponse(status_code=302),
            _MediaResponse(b"image-bytes"),
        ]
    )
    channel._client = client  # type: ignore[assignment]

    result = asyncio.run(
        channel._download_media_item(
            {
                "media": {
                    "full_url": "https://8.8.8.8/redirect",
                    "encrypt_query_param": "fallback-token",
                }
            },
            "image",
        )
    )

    assert result is not None
    assert Path(result).read_bytes() == b"image-bytes"
    assert len(client.calls) == 2
    assert client.calls[0][0] == "https://8.8.8.8/redirect"
    assert client.calls[0][1].get("follow_redirects") is False
    assert "encrypted_query_param=fallback-token" in client.calls[1][0]


# ---------------------------------------------------------------------------
# Low — WebSocket stale-owner takeover
# ---------------------------------------------------------------------------


def _ws_channel(tmp_path: Path) -> WebSocketChannel:
    gateway = build_gateway_services(workspace_path=tmp_path)
    return WebSocketChannel({}, MessageBus(), gateway=gateway)


class _Conn:
    def __init__(self, close_code=None, state_name: str = "OPEN") -> None:
        self.close_code = close_code
        self.state = SimpleNamespace(name=state_name)


def _live_conn() -> _Conn:
    return _Conn()


def test_claim_chat_rejects_live_owner(tmp_path: Path) -> None:
    channel = _ws_channel(tmp_path)
    owner = _live_conn()
    intruder = _live_conn()

    assert channel._claim_chat(owner, "chat-1") is True
    assert channel._claim_chat(intruder, "chat-1") is False
    assert channel._chat_owners["chat-1"] is owner


@pytest.mark.parametrize(
    "owner",
    [
        _Conn(close_code=1006, state_name="CLOSED"),
        _Conn(close_code=None, state_name="CLOSED"),
        _Conn(close_code=1000),
    ],
)
def test_claim_chat_takes_over_from_closed_owner(
    tmp_path: Path, owner: _Conn
) -> None:
    channel = _ws_channel(tmp_path)
    channel._attach(owner, "chat-1")
    channel._attach(owner, "chat-2")
    intruder = _live_conn()

    assert channel._claim_chat(intruder, "chat-1") is True
    assert channel._chat_owners["chat-1"] is intruder
    assert owner not in channel._subs.get("chat-1", set())
    assert owner not in channel._subs.get("chat-2", set())
    assert owner not in channel._conn_chats


# ---------------------------------------------------------------------------
# Low — dotenv Windows msvcrt locking fallback
# ---------------------------------------------------------------------------


class _FakeMsvcrt:
    LK_LOCK = 1
    LK_UNLCK = 0

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.calls: list[tuple[str, int, int]] = []

    def locking(self, fd: int, mode: int, nbytes: int) -> None:
        if mode == self.LK_LOCK:
            if not self._lock.acquire(timeout=2.0):
                raise OSError("lock timed out")
            self.calls.append(("lock", fd, nbytes))
            return
        if mode == self.LK_UNLCK:
            self._lock.release()
            self.calls.append(("unlock", fd, nbytes))
            return
        raise AssertionError(f"unexpected mode {mode}")


def test_dotenv_file_lock_windows_fallback_serializes_and_releases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = _FakeMsvcrt()
    monkeypatch.setattr(dotenv_mod, "fcntl", None)
    monkeypatch.setattr(dotenv_mod, "msvcrt", fake, raising=False)
    env_file = tmp_path / ".env"

    barrier = threading.Barrier(3)
    active = 0
    max_active = 0
    guard = threading.Lock()
    errors: list[BaseException] = []

    def worker() -> None:
        nonlocal active, max_active
        try:
            barrier.wait(timeout=2.0)
            with dotenv_mod._file_lock(env_file):
                with guard:
                    active += 1
                    max_active = max(max_active, active)
                time.sleep(0.05)
                with guard:
                    active -= 1
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(3)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5.0)

    assert not any(thread.is_alive() for thread in threads)
    assert errors == []
    assert max_active == 1
    assert [call[0] for call in fake.calls] == ["lock", "unlock"] * 3

    before = len(fake.calls)
    with pytest.raises(RuntimeError, match="boom"):
        with dotenv_mod._file_lock(env_file):
            raise RuntimeError("boom")
    assert [call[0] for call in fake.calls[before:]] == ["lock", "unlock"]

    with dotenv_mod._file_lock(env_file):
        pass
    assert [call[0] for call in fake.calls[before:]] == [
        "lock",
        "unlock",
        "lock",
        "unlock",
    ]


def test_write_env_values_uses_windows_fallback_and_preserves_updates(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = _FakeMsvcrt()
    monkeypatch.setattr(dotenv_mod, "fcntl", None)
    monkeypatch.setattr(dotenv_mod, "msvcrt", fake, raising=False)
    env_file = tmp_path / ".env"

    _write_env_values(env_file, {"KEY_A": "one"})
    _write_env_values(env_file, {"KEY_B": "two"})

    assert _read_env_values(env_file) == {"KEY_A": "one", "KEY_B": "two"}
    assert [call[0] for call in fake.calls] == ["lock", "unlock"] * 2


# ---------------------------------------------------------------------------
# Low — ledger sealed-segment verification cache
# ---------------------------------------------------------------------------


def _append_n(path: Path, count: int, start: int = 0) -> list[dict]:
    return [append_record(path, {"n": start + i}) for i in range(count)]


def test_append_record_detects_tampered_sealed_segment_after_cache_warm(
    tmp_path: Path,
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 4)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None
    append_record(led, {"n": 4})

    lines = archive.read_text(encoding="utf-8").splitlines()
    record = json.loads(lines[0])
    record["n"] = 999999
    lines[0] = json.dumps(record, ensure_ascii=False)
    archive.write_text("\n".join(lines) + "\n", encoding="utf-8")

    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(led, {"n": 5})
    assert excinfo.value.chain_break.reason == "record_hash_mismatch"


def test_repeated_appends_do_not_reverify_unchanged_sealed_segments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 3)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None

    sealed_verifications = 0
    real_iter_segment_lines = ledger_mod._iter_segment_lines

    def counting_iter_segment_lines(segments):
        nonlocal sealed_verifications
        sealed_verifications += 1
        return real_iter_segment_lines(segments)

    monkeypatch.setattr(
        ledger_mod, "_iter_segment_lines", counting_iter_segment_lines
    )

    append_record(led, {"n": 3})
    assert sealed_verifications == 1

    for i in range(4, 9):
        append_record(led, {"n": i})
    assert sealed_verifications == 1


def test_sealed_segment_witness_changes_on_same_length_rewrite(tmp_path: Path) -> None:
    segment = tmp_path / "audit_chain.0001.jsonl"
    segment.write_bytes(b"a" * 200)
    before = ledger_mod._sealed_segment_witness(segment)
    segment.write_bytes(b"b" * 200)
    after = ledger_mod._sealed_segment_witness(segment)

    assert before is not None
    assert after is not None
    assert before != after


def test_sealed_cache_rechecks_content_when_stat_signature_unchanged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 4)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None
    append_record(led, {"n": 4})
    original_stat = archive.stat()

    lines = archive.read_text(encoding="utf-8").splitlines()
    record = json.loads(lines[0])
    record["n"] = 9
    lines[0] = json.dumps(record, ensure_ascii=False)
    archive.write_text("\n".join(lines) + "\n", encoding="utf-8")

    real_stat = Path.stat

    def fixed_stat(self: Path, *args, **kwargs):
        if self == archive:
            return original_stat
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", fixed_stat)
    with pytest.raises(LedgerCorruptionError) as excinfo:
        append_record(led, {"n": 5})
    assert excinfo.value.chain_break.reason == "record_hash_mismatch"


def test_sealed_cache_skipped_when_stat_signature_unreliable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    led = tmp_path / "audit_chain.jsonl"
    _append_n(led, 3)
    archive = rotate_if_needed(led, max_bytes=1)
    assert archive is not None
    monkeypatch.setattr(ledger_mod, "_SEALED_CACHE_RELIABLE", False)

    sealed_verifications = 0
    real_iter_segment_lines = ledger_mod._iter_segment_lines

    def counting_iter_segment_lines(segments):
        nonlocal sealed_verifications
        sealed_verifications += 1
        return real_iter_segment_lines(segments)

    monkeypatch.setattr(ledger_mod, "_iter_segment_lines", counting_iter_segment_lines)
    append_record(led, {"n": 3})
    append_record(led, {"n": 4})

    assert sealed_verifications == 2
